// Prototype: index.scip (scip-java) -> SQLite code graph with derived call edges.
// Usage: ingest <index.scip> <out.db>
package main

import (
	"context"
	"database/sql"
	"fmt"
	"log"
	"os"
	"sort"
	"strings"

	"github.com/scip-code/scip/bindings/go/scip"
	_ "modernc.org/sqlite"
)

const schema = `
PRAGMA journal_mode = OFF;
PRAGMA synchronous = OFF;
CREATE TABLE document (
  id   INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE
);
CREATE TABLE symbol (
  id           INTEGER PRIMARY KEY,
  scip_symbol  TEXT NOT NULL UNIQUE,
  kind         TEXT NOT NULL,          -- type | method | constructor | field | other
  scip_kind    TEXT,                   -- SymbolInformation.Kind (Class, Interface, AbstractMethod, ...)
  name         TEXT NOT NULL,
  owner_id     INTEGER REFERENCES symbol(id),   -- enclosing type (or package-level null)
  package      TEXT NOT NULL,          -- e.g. com/acme/order/
  module       TEXT NOT NULL,          -- '<manager> <name> <version>' from the symbol
  document_id  INTEGER REFERENCES document(id),
  def_start_line INTEGER, def_start_col INTEGER, def_end_line INTEGER, def_end_col INTEGER,
  is_external  INTEGER NOT NULL DEFAULT 1   -- 0 once a definition is seen in this index
);
CREATE TABLE edge (
  src_id INTEGER NOT NULL REFERENCES symbol(id),
  dst_id INTEGER NOT NULL REFERENCES symbol(id),
  kind   TEXT NOT NULL CHECK (kind IN ('CALLS','INSTANTIATES','REFERENCES_TYPE','ACCESSES_FIELD')),
  count  INTEGER NOT NULL,
  PRIMARY KEY (src_id, kind, dst_id)
) WITHOUT ROWID;
CREATE INDEX edge_by_dst ON edge(dst_id, kind, src_id);
CREATE TABLE raw_relationship (            -- as emitted, direction not yet trusted
  src_id INTEGER NOT NULL, dst_id INTEGER NOT NULL,
  is_implementation INTEGER NOT NULL, is_reference INTEGER NOT NULL,
  PRIMARY KEY (src_id, dst_id)
) WITHOUT ROWID;
CREATE TABLE type_parent (                 -- class/interface -> direct supertype
  child_id INTEGER NOT NULL, parent_id INTEGER NOT NULL,
  PRIMARY KEY (child_id, parent_id)
) WITHOUT ROWID;
CREATE INDEX type_parent_by_parent ON type_parent(parent_id, child_id);
CREATE TABLE method_override (             -- overriding method -> overridden method
  child_id INTEGER NOT NULL, parent_id INTEGER NOT NULL,
  PRIMARY KEY (child_id, parent_id)
) WITHOUT ROWID;
CREATE INDEX method_override_by_parent ON method_override(parent_id, child_id);
CREATE TABLE dispatch_target (            -- id -> itself and every method it (transitively) overrides
  id INTEGER NOT NULL, target_id INTEGER NOT NULL,
  PRIMARY KEY (id, target_id)
) WITHOUT ROWID;
CREATE INDEX dispatch_target_by_target ON dispatch_target(target_id, id);
CREATE TABLE ingest_stat (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
`

type scope struct {
	sym   string
	kind  string
	r     scip.Range
	order int
}

type ref struct {
	sym string
	r   scip.Range
}

type edgeKey struct{ src, dst int64; kind string }

type ingester struct {
	db      *sql.DB
	tx      *sql.Tx
	ids     map[string]int64
	kinds   map[string]string
	edges   map[edgeKey]int64
	stats   map[string]int64
	insSym  *sql.Stmt
	updDef  *sql.Stmt
	insDoc  *sql.Stmt
	insRel  *sql.Stmt
}

// classify by the last descriptor of the symbol string (SCIP symbol grammar).
func classify(sym string) (kind, name, owner, pkg, module string, ok bool) {
	s, err := scip.ParseSymbol(sym)
	if err != nil || len(s.Descriptors) == 0 {
		return "", "", "", "", "", false
	}
	d := s.Descriptors[len(s.Descriptors)-1]
	switch d.Suffix {
	case scip.Descriptor_Method:
		if d.Name == "<init>" {
			kind = "constructor"
		} else {
			kind = "method"
		}
	case scip.Descriptor_Type:
		kind = "type"
	case scip.Descriptor_Term:
		kind = "field"
	default:
		kind = "other" // package/namespace, parameter, type parameter, meta, macro
	}
	name = d.Name
	var pkgParts []string
	ownerIdx := -1
	for i, x := range s.Descriptors[:len(s.Descriptors)-1] {
		if x.Suffix == scip.Descriptor_Namespace {
			pkgParts = append(pkgParts, x.Name)
		}
		if x.Suffix == scip.Descriptor_Type {
			ownerIdx = i
		}
	}
	if ownerIdx >= 0 {
		o := &scip.Symbol{Scheme: s.Scheme, Package: s.Package, Descriptors: s.Descriptors[:ownerIdx+1]}
		owner = scip.VerboseSymbolFormatter.FormatSymbol(o)
	}
	pkg = strings.Join(pkgParts, "/")
	if pkg != "" {
		pkg += "/"
	}
	if s.Package != nil {
		module = s.Package.Manager + " " + s.Package.Name + " " + s.Package.Version
	}
	return kind, name, owner, pkg, module, true
}

func (in *ingester) symbolID(sym string) (int64, string, bool) {
	if id, ok := in.ids[sym]; ok {
		return id, in.kinds[sym], true
	}
	kind, name, owner, pkg, module, ok := classify(sym)
	if !ok {
		in.stats["unparsable_symbol"]++
		return 0, "", false
	}
	var ownerID sql.NullInt64
	if owner != "" {
		if oid, _, ok := in.symbolID(owner); ok {
			ownerID = sql.NullInt64{Int64: oid, Valid: true}
		}
	}
	res, err := in.insSym.Exec(sym, kind, name, ownerID, pkg, module)
	if err != nil {
		log.Fatal(err)
	}
	id, _ := res.LastInsertId()
	in.ids[sym] = id
	in.kinds[sym] = kind
	return id, kind, true
}

func contains(outer, inner scip.Range) bool {
	return !inner.Start.Less(outer.Start) && !outer.End.Less(inner.End)
}

func wellFormed(r scip.Range) bool {
	return r.Start.Line >= 0 && r.Start.Character >= 0 && r.End.Line >= 0 && r.End.Character >= 0 &&
		!r.End.Less(r.Start)
}

func edgeKind(targetKind string) (string, bool) {
	switch targetKind {
	case "method":
		return "CALLS", true // NB: also method references (Foo::bar); SCIP does not tell them apart
	case "constructor":
		return "INSTANTIATES", true
	case "type":
		return "REFERENCES_TYPE", true
	case "field":
		return "ACCESSES_FIELD", true
	}
	return "", false
}

func (in *ingester) visitDocument(_ context.Context, d *scip.Document) error {
	res, err := in.insDoc.Exec(d.RelativePath)
	if err != nil {
		return err
	}
	docID, _ := res.LastInsertId()

	// 1. SymbolInformation: kind + raw relationships.
	for _, si := range d.Symbols {
		if scip.IsLocalSymbol(si.Symbol) {
			continue
		}
		id, _, ok := in.symbolID(si.Symbol)
		if !ok {
			continue
		}
		if si.Kind != scip.SymbolInformation_UnspecifiedKind {
			k := si.Kind.String()
			// scip-java reports annotation types as Interface; the signature says "@interface".
			if si.Kind == scip.SymbolInformation_Interface && si.SignatureDocumentation != nil &&
				strings.Contains(si.SignatureDocumentation.Text, "@interface ") {
				k = "Annotation"
			}
			if _, err := in.tx.Exec(`UPDATE symbol SET scip_kind=? WHERE id=?`, k, id); err != nil {
				return err
			}
		}
		for _, rel := range si.Relationships {
			if !rel.IsImplementation || scip.IsLocalSymbol(rel.Symbol) {
				continue
			}
			rid, _, ok := in.symbolID(rel.Symbol)
			if !ok {
				continue
			}
			if _, err := in.insRel.Exec(id, rid, 1, b2i(rel.IsReference)); err != nil {
				return err
			}
		}
	}

	// 2. Split occurrences into scopes (global definitions with an enclosing range) and references.
	var scopes []scope
	var refs []ref
	for i, o := range d.Occurrences {
		in.stats["occurrences_total"]++
		if o.Symbol == "" || scip.IsLocalSymbol(o.Symbol) {
			in.stats["occurrences_local_or_empty"]++
			continue
		}
		r, ok := o.SourceRange()
		if !ok || !wellFormed(r) {
			in.stats["bad_occurrence_range"]++
			continue
		}
		if o.SymbolRoles&int32(scip.SymbolRole_Definition) != 0 {
			id, kind, ok := in.symbolID(o.Symbol)
			if !ok {
				continue
			}
			er, hasEnc := o.EnclosingSourceRange()
			if !hasEnc {
				in.stats["definition_without_enclosing_range"]++
				// still record where it is defined
				er = r
			} else if !wellFormed(er) {
				in.stats["malformed_enclosing_range"]++
				continue
			} else if !contains(er, r) {
				in.stats["enclosing_range_not_containing_occurrence"]++ // kept: e.g. Lombok-generated getters
			}
			if _, err := in.updDef.Exec(docID, er.Start.Line, er.Start.Character, er.End.Line, er.End.Character, id); err != nil {
				return err
			}
			if hasEnc && kind != "other" {
				scopes = append(scopes, scope{sym: o.Symbol, kind: kind, r: er, order: i})
			}
			continue
		}
		refs = append(refs, ref{sym: o.Symbol, r: r})
	}

	// 3. Sweep: innermost enclosing scope for every reference.
	sort.Slice(scopes, func(a, b int) bool {
		if c := scopes[a].r.Start.Compare(scopes[b].r.Start); c != 0 {
			return c < 0
		}
		if c := scopes[a].r.End.Compare(scopes[b].r.End); c != 0 {
			return c > 0 // outer first when starts tie
		}
		return scopes[a].order < scopes[b].order
	})
	sort.Slice(refs, func(a, b int) bool { return refs[a].r.Start.Less(refs[b].r.Start) })

	var stack []scope
	next := 0
	for _, rf := range refs {
		for next < len(scopes) && !rf.r.Start.Less(scopes[next].r.Start) {
			stack = append(stack, scopes[next])
			next++
		}
		// innermost member first; prefer method/constructor, then field, then type.
		var caller *scope
		for _, want := range []string{"executable", "field", "type"} {
			for i := len(stack) - 1; i >= 0; i-- {
				s := &stack[i]
				if !contains(s.r, rf.r) {
					continue
				}
				if (want == "executable" && (s.kind == "method" || s.kind == "constructor")) || s.kind == want {
					caller = s
					break
				}
			}
			if caller != nil {
				break
			}
		}
		// drop scopes that end before this reference starts; they cannot contain later refs.
		kept := stack[:0]
		for _, s := range stack {
			if rf.r.Start.Less(s.r.End) || rf.r.Start == s.r.End {
				kept = append(kept, s)
			}
		}
		stack = kept
		if caller == nil {
			in.stats["reference_outside_any_scope"]++ // imports, package clause
			continue
		}
		srcID, _, _ := in.symbolID(caller.sym)
		dstID, dstKind, ok := in.symbolID(rf.sym)
		if !ok || srcID == dstID {
			continue
		}
		k, ok := edgeKind(dstKind)
		if !ok {
			continue
		}
		in.edges[edgeKey{srcID, dstID, k}]++
	}
	in.stats["documents"]++
	return nil
}

func b2i(b bool) int {
	if b {
		return 1
	}
	return 0
}

func main() {
	if len(os.Args) != 3 {
		log.Fatal("usage: ingest <index.scip> <out.db>")
	}
	_ = os.Remove(os.Args[2])
	db, err := sql.Open("sqlite", os.Args[2])
	if err != nil {
		log.Fatal(err)
	}
	if _, err := db.Exec(schema); err != nil {
		log.Fatal(err)
	}
	tx, _ := db.Begin()
	in := &ingester{db: db, tx: tx, ids: map[string]int64{}, kinds: map[string]string{}, edges: map[edgeKey]int64{}, stats: map[string]int64{}}
	in.insSym, _ = tx.Prepare(`INSERT INTO symbol(scip_symbol, kind, name, owner_id, package, module) VALUES (?,?,?,?,?,?)`)
	in.updDef, _ = tx.Prepare(`UPDATE symbol SET document_id=?, def_start_line=?, def_start_col=?, def_end_line=?, def_end_col=?, is_external=0 WHERE id=?`)
	in.insDoc, _ = tx.Prepare(`INSERT INTO document(path) VALUES (?)`)
	in.insRel, _ = tx.Prepare(`INSERT OR IGNORE INTO raw_relationship VALUES (?,?,?,?)`)

	f, err := os.Open(os.Args[1])
	if err != nil {
		log.Fatal(err)
	}
	v := scip.IndexVisitor{VisitDocument: in.visitDocument}
	if err := v.ParseStreaming(context.Background(), f); err != nil {
		log.Fatal(err)
	}
	ins, _ := tx.Prepare(`INSERT INTO edge VALUES (?,?,?,?)`)
	for k, c := range in.edges {
		if _, err := ins.Exec(k.src, k.dst, k.kind, c); err != nil {
			log.Fatal(err)
		}
	}
	// 4. Normalise relationship direction.
	//    Type level: scip-java emits child -> parent only (extends and implements alike).
	//    Method level: emitted in BOTH directions, so keep a pair only if the child's owner
	//    is a (transitive) subtype of the parent's owner.
	post := `
INSERT OR IGNORE INTO type_parent
  SELECT r.src_id, r.dst_id FROM raw_relationship r
  JOIN symbol a ON a.id = r.src_id AND a.kind = 'type'
  JOIN symbol b ON b.id = r.dst_id AND b.kind = 'type';
INSERT OR IGNORE INTO method_override
  WITH RECURSIVE sup(child, ancestor) AS (
    SELECT child_id, parent_id FROM type_parent
    UNION
    SELECT s.child, tp.parent_id FROM sup s JOIN type_parent tp ON tp.child_id = s.ancestor
  )
  SELECT r.src_id, r.dst_id FROM raw_relationship r
  JOIN symbol a ON a.id = r.src_id AND a.kind = 'method'
  JOIN symbol b ON b.id = r.dst_id AND b.kind = 'method'
  WHERE EXISTS (SELECT 1 FROM sup WHERE sup.child = a.owner_id AND sup.ancestor = b.owner_id);
INSERT OR IGNORE INTO dispatch_target
  WITH RECURSIVE up(id, target_id) AS (
    SELECT id, id FROM symbol WHERE kind = 'method'
    UNION
    SELECT up.id, mo.parent_id FROM up JOIN method_override mo ON mo.child_id = up.target_id
  )
  SELECT id, target_id FROM up;
`
	if _, err := tx.Exec(post); err != nil {
		log.Fatal(err)
	}
	// 5. Annotation arguments such as @Incubating(since = "6.2") reference the annotation's
	//    element method; they are not calls. Only annotation types defined in this index are
	//    recognised (external ones have no SymbolInformation here).
	res, err := tx.Exec(`DELETE FROM edge WHERE kind = 'CALLS' AND dst_id IN (
	  SELECT m.id FROM symbol m JOIN symbol o ON o.id = m.owner_id WHERE o.scip_kind = 'Annotation')`)
	if err != nil {
		log.Fatal(err)
	}
	n, _ := res.RowsAffected()
	in.stats["annotation_element_edges_dropped"] = n
	for k, v := range in.stats {
		tx.Exec(`INSERT INTO ingest_stat VALUES (?,?)`, k, v)
	}
	if err := tx.Commit(); err != nil {
		log.Fatal(err)
	}
	fmt.Printf("symbols=%d edges=%d stats=%v\n", len(in.ids), len(in.edges), in.stats)
}
