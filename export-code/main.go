// Export index.scip + graph.db into static, sharded JSON for the code explorer.
// usage: export index.scip graph.db source-root out-dir
package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/scip-code/scip/bindings/go/scip"
	_ "modernc.org/sqlite"
)

type occ struct {
	l, c0, c1 int32
	sym       string
	def       bool
	encEnd    int32 // enclosing range end line for definitions, -1 if none
}
type info struct {
	sig, doc, kind, display string
}
type doc struct {
	path   string
	occs   []occ
	locals map[string]info
}

type sym struct {
	scip                 string
	name, kind           string
	owner                int // idx
	pkg                  string
	file, line, col      int
	external             bool
	sig, doc             string
	refs                 []int32 // doc,line,col triples
	nrefs                int
	sup, sub, ovr, ovb   []int
	micro                int
	dbid                 int64
}

var initRe = regexp.MustCompile(`\((\+\d+)?\)\.$`)

func must(err error) {
	if err != nil {
		log.Fatal(err)
	}
}

func main() {
	idxPath, dbPath, srcRoot, out := os.Args[1], os.Args[2], os.Args[3], os.Args[4]
	var docs []*doc
	ginfo := map[string]info{}
	f, err := os.Open(idxPath)
	must(err)
	v := scip.IndexVisitor{VisitDocument: func(_ context.Context, d *scip.Document) error {
		D := &doc{path: d.RelativePath, locals: map[string]info{}}
		for _, si := range d.Symbols {
			in := info{sig: si.SignatureDocumentation.GetText(), doc: strings.TrimSpace(strings.Join(si.Documentation, "\n")), kind: si.Kind.String(), display: si.DisplayName}
			if si.Kind == scip.SymbolInformation_Interface && strings.Contains(in.sig, "@interface ") {
				in.kind = "Annotation"
			}
			if scip.IsLocalSymbol(si.Symbol) {
				D.locals[si.Symbol] = in
			} else {
				ginfo[si.Symbol] = in
			}
		}
		for _, o := range d.Occurrences {
			if o.Symbol == "" {
				continue
			}
			r, ok := o.SourceRange()
			if !ok {
				continue
			}
			c1 := r.End.Character
			if r.End.Line != r.Start.Line {
				c1 = r.Start.Character + 1
			}
			oc := occ{l: r.Start.Line, c0: r.Start.Character, c1: c1, sym: o.Symbol, def: o.SymbolRoles&int32(scip.SymbolRole_Definition) != 0, encEnd: -1}
			if oc.def {
				if er, ok := o.EnclosingSourceRange(); ok {
					oc.encEnd = er.End.Line
				}
			}
			D.occs = append(D.occs, oc)
		}
		sort.Slice(D.occs, func(i, j int) bool {
			a, b := D.occs[i], D.occs[j]
			if a.l != b.l {
				return a.l < b.l
			}
			return a.c0 < b.c0
		})
		docs = append(docs, D)
		return nil
	}}
	must(v.ParseStreaming(context.Background(), f))
	sort.Slice(docs, func(i, j int) bool { return docs[i].path < docs[j].path })
	docIdx := map[string]int{}
	for i, d := range docs {
		docIdx[d.path] = i
	}

	// Global symbol table from graph.db (kinds, owners, relationships).
	db, err := sql.Open("sqlite", dbPath)
	must(err)
	type row struct {
		id                     int64
		s, kind, name, pkg     string
		sk                     sql.NullString
		owner                  sql.NullInt64
	}
	rows, err := db.Query(`SELECT id, scip_symbol, kind, scip_kind, name, owner_id, package FROM symbol`)
	must(err)
	byScip := map[string]*sym{}
	byDB := map[int64]*sym{}
	ownerDB := map[*sym]int64{}
	for rows.Next() {
		var r row
		must(rows.Scan(&r.id, &r.s, &r.kind, &r.sk, &r.name, &r.owner, &r.pkg))
		k := r.sk.String
		if k == "" {
			k = map[string]string{"type": "Type", "method": "Method", "constructor": "Constructor", "field": "Field", "other": "Other"}[r.kind]
		}
		s := &sym{scip: r.s, name: r.name, kind: k, pkg: r.pkg, file: -1, line: -1, external: true, micro: -1, owner: -1, dbid: r.id}
		if r.kind == "constructor" {
			s.name = "<init>"
		}
		if !scip.IsLocalSymbol(r.s) {
			if p, err := scip.ParseSymbol(r.s); err == nil && len(p.Descriptors) > 0 && p.Descriptors[len(p.Descriptors)-1].Suffix == scip.Descriptor_Namespace {
				var parts []string
				for _, x := range p.Descriptors {
					parts = append(parts, x.Name)
				}
				s.kind, s.name = "Package", strings.Join(parts, ".")
			}
		}
		byScip[r.s] = s
		byDB[r.id] = s
		if r.owner.Valid {
			ownerDB[s] = r.owner.Int64
		}
	}
	// Symbols seen only in occurrences (packages, etc.).
	for _, d := range docs {
		for _, o := range d.occs {
			if scip.IsLocalSymbol(o.sym) || byScip[o.sym] != nil {
				continue
			}
			p, err := scip.ParseSymbol(o.sym)
			if err != nil || len(p.Descriptors) == 0 {
				continue
			}
			last := p.Descriptors[len(p.Descriptors)-1]
			k := "Other"
			name := last.Name
			if last.Suffix == scip.Descriptor_Namespace {
				k = "Package"
				var parts []string
				for _, x := range p.Descriptors {
					parts = append(parts, x.Name)
				}
				name = strings.Join(parts, ".")
			}
			byScip[o.sym] = &sym{scip: o.sym, name: name, kind: k, file: -1, line: -1, external: true, micro: -1, owner: -1}
		}
	}
	// Definitions.
	for di, d := range docs {
		for _, o := range d.occs {
			if !o.def || scip.IsLocalSymbol(o.sym) {
				continue
			}
			s := byScip[o.sym]
			if s != nil && s.file < 0 {
				s.file, s.line, s.col, s.external = di, int(o.l), int(o.c0), false
			}
		}
	}
	for k, in := range ginfo {
		if s := byScip[k]; s != nil {
			s.sig, s.doc = in.sig, in.doc
			if in.kind == "Annotation" {
				s.kind = "Annotation"
			}
		}
	}
	// Order: internal by (file, line, col), then external by name.
	all := make([]*sym, 0, len(byScip))
	for _, s := range byScip {
		all = append(all, s)
	}
	sort.Slice(all, func(i, j int) bool {
		a, b := all[i], all[j]
		if a.external != b.external {
			return !a.external
		}
		if a.file != b.file {
			return a.file < b.file
		}
		if a.line != b.line {
			return a.line < b.line
		}
		if a.col != b.col {
			return a.col < b.col
		}
		return a.scip < b.scip
	})
	idx := map[*sym]int{}
	for i, s := range all {
		idx[s] = i
	}
	for s, o := range ownerDB {
		if os := byDB[o]; os != nil {
			s.owner = idx[os]
		}
	}
	// References.
	for di, d := range docs {
		for _, o := range d.occs {
			if o.def || scip.IsLocalSymbol(o.sym) {
				continue
			}
			s := byScip[o.sym]
			if s == nil {
				continue
			}
			s.nrefs++
			if s.nrefs <= 3000 {
				s.refs = append(s.refs, int32(di), o.l, o.c0)
			}
		}
	}
	rel := func(q string, add func(a, b *sym)) {
		rs, err := db.Query(q)
		must(err)
		for rs.Next() {
			var a, b int64
			must(rs.Scan(&a, &b))
			if x, y := byDB[a], byDB[b]; x != nil && y != nil {
				add(x, y)
			}
		}
	}
	rel(`SELECT child_id, parent_id FROM type_parent`, func(c, p *sym) { c.sup = append(c.sup, idx[p]); p.sub = append(p.sub, idx[c]) })
	rel(`SELECT child_id, parent_id FROM method_override`, func(c, p *sym) { c.ovr = append(c.ovr, idx[p]); p.ovb = append(p.ovb, idx[c]) })
	var microSym []int
	// Same method order as export.py's micro.json.
	{
		tset := map[int64]bool{}
		rs, _ := db.Query(`SELECT id FROM symbol WHERE kind='type' AND is_external=0`)
		for rs.Next() {
			var id int64
			rs.Scan(&id)
			tset[id] = true
		}
		rs, _ = db.Query(`SELECT m.id, m.owner_id FROM symbol m WHERE m.kind IN ('method','constructor') AND m.is_external=0 AND m.owner_id IS NOT NULL`)
		n := 0
		for rs.Next() {
			var id, owner int64
			rs.Scan(&id, &owner)
			if !tset[owner] {
				continue
			}
			byDB[id].micro = n
			n++
		}
		log.Println("micro methods", n)
		microSym = make([]int, n)
		for _, s := range all {
			if s.micro >= 0 {
				microSym[s.micro] = idx[s]
			}
		}
	}

	must(os.MkdirAll(filepath.Join(out, "f"), 0o755))
	must(os.MkdirAll(filepath.Join(out, "s"), 0o755))
	write := func(p string, v any) int {
		var b bytes.Buffer
		enc := json.NewEncoder(&b)
		enc.SetEscapeHTML(false)
		must(enc.Encode(v))
		must(os.WriteFile(filepath.Join(out, p), b.Bytes(), 0o644))
		return b.Len()
	}
	// symbols.json: search index + table.
	kinds := []string{}
	kidx := map[string]int{}
	K := func(k string) int {
		if i, ok := kidx[k]; ok {
			return i
		}
		kidx[k] = len(kinds)
		kinds = append(kinds, k)
		return len(kinds) - 1
	}
	pkgs := []string{}
	pidx := map[string]int{}
	P := func(p string) int {
		if i, ok := pidx[p]; ok {
			return i
		}
		pidx[p] = len(pkgs)
		pkgs = append(pkgs, p)
		return len(pkgs) - 1
	}
	n := len(all)
	names := make([]string, n)
	ks, ow, fl, ln, pk := make([]int, n), make([]int, n), make([]int, n), make([]int, n), make([]int, n)
	nInternal := 0
	for i, s := range all {
		names[i] = s.name
		ks[i] = K(s.kind)
		ow[i] = s.owner
		fl[i] = s.file
		ln[i] = s.line
		pk[i] = -1
		if s.owner < 0 && s.kind != "Package" {
			pk[i] = P(strings.TrimSuffix(strings.ReplaceAll(s.pkg, "/", "."), "."))
		}
		if !s.external {
			nInternal = i + 1
		}
	}
	paths := make([]string, len(docs))
	for i, d := range docs {
		paths[i] = d.path
	}
	sz := write("symbols.json", map[string]any{"kinds": kinds, "pkgs": pkgs, "files": paths, "internal": nInternal, "n": names, "k": ks, "o": ow, "f": fl, "l": ln, "p": pk})
	log.Println("symbols.json", sz, "symbols", n, "internal", nInternal)

	write("micro2sym.json", microSym)
	// Symbol detail shards.
	type det struct {
		G  string  `json:"g,omitempty"`
		D  string  `json:"d,omitempty"`
		C  int     `json:"c,omitempty"`
		R  []int32 `json:"r,omitempty"`
		RN int     `json:"rn,omitempty"`
		Sp []int   `json:"sp,omitempty"`
		Sb []int   `json:"sb,omitempty"`
		Ov []int   `json:"ov,omitempty"`
		Ob []int   `json:"ob,omitempty"`
		M  *int    `json:"m,omitempty"`
	}
	total := 0
	for b := 0; b*256 < n; b++ {
		m := map[int]det{}
		for i := b * 256; i < n && i < (b+1)*256; i++ {
			s := all[i]
			d := det{G: s.sig, D: s.doc, C: s.col, R: s.refs, RN: s.nrefs, Sp: s.sup, Sb: s.sub, Ov: s.ovr, Ob: s.ovb}
			if s.micro >= 0 {
				mi := s.micro
				d.M = &mi
			}
			m[i] = d
		}
		total += write(fmt.Sprintf("s/%d.json", b), m)
	}
	log.Println("symbol shards", total)

	// File shards.
	total = 0
	missing := 0
	for di, d := range docs {
		src, err := os.ReadFile(filepath.Join(srcRoot, d.path))
		if err != nil {
			missing++
		}
		lidx := map[string]int{}
		var locals [][]string
		var o []int
		var enc []int
		for _, x := range d.occs {
			var ref int
			if scip.IsLocalSymbol(x.sym) {
				i, ok := lidx[x.sym]
				if !ok {
					i = len(locals)
					lidx[x.sym] = i
					in := d.locals[x.sym]
					locals = append(locals, []string{in.display, in.sig})
				}
				ref = -(i + 1)
			} else {
				s := byScip[x.sym]
				if s == nil {
					continue
				}
				ref = idx[s]
				if x.def && x.encEnd >= 0 {
					enc = append(enc, ref, int(x.encEnd))
				}
			}
			r := 0
			if x.def {
				r = 1
			}
			o = append(o, int(x.l), int(x.c0), int(x.c1), ref, r)
		}
		total += write(fmt.Sprintf("f/%d.json", di), map[string]any{"p": d.path, "s": string(src), "o": o, "L": locals, "e": enc})
	}
	log.Println("file shards", total, "missing sources", missing)
}
