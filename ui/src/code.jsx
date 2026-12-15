import React, { useEffect, useMemo, useRef, useState, useCallback, useLayoutEffect } from 'react';
import { BADGE, CAT, symDetail, loadFile, lexLine, parseDoc } from './codedata.js';

const LH = 20;
const fmt = (n) => n.toLocaleString('en-US');
const base = (p) => p.slice(p.lastIndexOf('/') + 1);
const dirOf = (p) => p.slice(0, Math.max(0, p.lastIndexOf('/')));
const shortDir = (p) => p.replace(/^hibernate-core\/src\/main\/java\//, '').replace(/^hibernate-core\/target\/generated\/sources\/[^/]+\/main\/(?:[^/]+\/)?/, 'generated: ');

export function useMedia(q) {
  const [m, setM] = useState(() => matchMedia(q).matches);
  useEffect(() => { const mq = matchMedia(q); const f = () => setM(mq.matches); mq.addEventListener('change', f); return () => mq.removeEventListener('change', f); }, [q]);
  return m;
}
function useAsync(fn, deps) {
  const [st, setSt] = useState({ v: null, err: null, loading: true });
  useEffect(() => {
    let live = true;
    setSt((s) => ({ v: s.v, err: null, loading: true }));
    Promise.resolve().then(fn).then((v) => live && setSt({ v, err: null, loading: false }), (err) => live && setSt({ v: null, err, loading: false }));
    return () => { live = false; };
  }, deps); // eslint-disable-line
  return st;
}

export function Badge({ kind }) {
  const [ch, title] = BADGE[kind] || BADGE.Other;
  const c = kind === 'local' ? 'local' : CAT[kind] || 'other';
  return <i className={'bdg b-' + c + (kind === 'Interface' ? ' b-iface' : '') + (kind === 'Enum' ? ' b-enum' : '') + (kind === 'Annotation' ? ' b-anno' : '')} title={title}>{ch}</i>;
}

function Hl({ text, q }) {
  const t = (q || '').split(/[#.]/).pop().trim().toLowerCase();
  const i = t ? text.toLowerCase().indexOf(t) : -1;
  if (i < 0) return text;
  return <>{text.slice(0, i)}<mark>{text.slice(i, i + t.length)}</mark>{text.slice(i + t.length)}</>;
}

// ---------- Java line rendering with SCIP occurrences on top ----------
function symClass(X, o, selG, selL) {
  const r = o[2];
  let c = 'sy';
  if (r < 0) c += ' s-v' + (selL != null && -(r + 1) === selL ? ' hl' : '');
  else {
    const k = X.kind(r), cat = CAT[k] || 'other';
    c += ' s-' + cat + (k === 'StaticField' ? ' s-st' : '') + (k === 'Interface' ? ' s-iface' : '') + (r === selG ? ' hl' : '');
  }
  if (o[3] & 1) c += ' s-def';
  return c;
}
function renderLine(X, P, l, selG, selL) {
  const s = P.lines[l];
  let toks = P.tokCache.get(l);
  if (!toks) { toks = lexLine(s, P.st[l])[0]; P.tokCache.set(l, toks); }
  const n = s.length;
  if (!n) return null;
  const cls = new Array(n).fill('');
  for (const [a, b, c] of toks) for (let j = a; j < b; j++) cls[j] = c;
  const oc = P.occ[l] || [];
  const own = new Int32Array(n).fill(-1);
  oc.forEach((o, k) => { for (let j = o[0]; j < Math.min(o[1], n); j++) own[j] = k; });
  const out = [];
  let j = 0;
  while (j < n) {
    let e = j + 1;
    while (e < n && own[e] === own[j] && (own[j] >= 0 || cls[e] === cls[j])) e++;
    if (own[j] >= 0) { const o = oc[own[j]]; out.push(<span key={j} data-r={o[2]} role="button" className={symClass(X, o, selG, selL)}>{s.slice(j, e)}</span>); }
    else if (cls[j]) out.push(<span key={j} className={'t-' + cls[j]}>{s.slice(j, e)}</span>);
    else out.push(s.slice(j, e));
    j = e;
  }
  return out;
}
export function Sig({ text }) {
  if (!text) return null;
  const toks = lexLine(text, 0)[0];
  const out = []; let j = 0;
  for (const [a, b, c] of toks) { if (a > j) out.push(text.slice(j, a)); out.push(<span key={a} className={'t-' + c}>{text.slice(a, b)}</span>); j = b; }
  if (j < text.length) out.push(text.slice(j));
  return <pre className="sigblk"><code>{out}</code></pre>;
}

function scopeAt(X, P, line) {
  const chain = [];
  for (const d of P.defs) {
    if (d.line > line) break;
    if (d.ref < 0) continue;
    const c = X.cat(d.ref);
    if (c !== 'type' && c !== 'method') continue;
    const end = P.encEnd.get(d.ref);
    if (end != null && end >= line) chain.push(d);
  }
  return chain.slice(-3);
}

function CodeView({ X, P, line, flashKey, selG, selL, onSym, onHover, onLeave }) {
  const sc = useRef(null);
  const [top, setTop] = useState(0);
  const [h, setH] = useState(600);
  const [flash, setFlash] = useState(null);
  useLayoutEffect(() => {
    const el = sc.current; if (!el) return;
    const H = el.clientHeight || 600;
    setH(H);
    const y = Math.max(0, line * LH - H * 0.3);
    el.scrollTop = y; setTop(y);
    setFlash(line);
    const t = setTimeout(() => setFlash(null), 1600);
    return () => clearTimeout(t);
  }, [P, line, flashKey]);
  useEffect(() => {
    const el = sc.current; if (!el) return;
    const ro = new ResizeObserver(() => setH(el.clientHeight)); ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const first = Math.max(0, Math.floor(top / LH) - 30);
  const last = Math.min(P.lines.length, Math.ceil((top + h) / LH) + 30);
  const rows = [];
  for (let l = first; l < last; l++) {
    rows.push(
      <div key={l} className={'ln' + (l === flash ? ' flash' : '') + (l === line ? ' cur' : '')} style={{ top: l * LH }} data-l={l}>
        <span className="no">{l + 1}</span><span className="tx">{renderLine(X, P, l, selG, selL)}</span>
      </div>,
    );
  }
  const scope = scopeAt(X, P, Math.floor(top / LH) + 1);
  const click = (e) => {
    const el = e.target.closest('[data-r]');
    if (!el) return;
    const l = +el.closest('[data-l]').dataset.l;
    onSym(+el.dataset.r, l, el.classList.contains('s-def'));
  };
  const over = (e) => {
    const el = e.target.closest && e.target.closest('[data-r]');
    if (el) onHover(+el.dataset.r, el); else onLeave();
  };
  return (
    <div className="codewrap">
      <div className="scope">
        {scope.length ? scope.map((d, k) => (
          <button key={k} onClick={() => { sc.current.scrollTop = Math.max(0, d.line * LH - 40); }}><Badge kind={X.kind(d.ref)} />{X.name(d.ref)}{X.cat(d.ref) === 'method' ? '()' : ''}</button>
        )) : <span className="muted">top of file</span>}
      </div>
      <div className="code" ref={sc} onScroll={(e) => { setTop(e.currentTarget.scrollTop); onLeave(); }} onClick={click} onMouseOver={over} onMouseLeave={onLeave}>
        <div className="lines" style={{ height: P.lines.length * LH, minWidth: `calc(${P.maxw + 2}ch + 64px)` }}>{rows}</div>
      </div>
    </div>
  );
}

// ---------- panes ----------
const FILTERS = [['all', 'All'], ['type', 'Types'], ['method', 'Methods'], ['field', 'Fields'], ['pkg', 'Packages']];
function SearchPane({ X, q, setQ, filter, setFilter, onPick, inputRef }) {
  const res = useMemo(() => X.search(q, filter), [X, q, filter]);
  return (
    <div className="pane">
      <div className="filters">{FILTERS.map(([k, l]) => <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{l}</button>)}</div>
      {!q && (
        <div className="hint">
          <p>Search all {fmt(X.N)} symbols: classes, interfaces, methods, fields and packages.</p>
          <p>Try <button className="lnk" onClick={() => setQ('SessionImpl')}>SessionImpl</button>, <button className="lnk" onClick={() => setQ('SFI')}>SFI</button> (camel case), <button className="lnk" onClick={() => setQ('Session.merge')}>Session.merge</button> or <button className="lnk" onClick={() => setQ('engine.spi.')}>engine.spi.</button></p>
        </div>
      )}
      {q && <p className="count">{res.total ? `${fmt(res.total)} matches${res.total > res.items.length ? `, top ${res.items.length}` : ''}` : 'No matching symbols'}</p>}
      <ul className="list">
        {(res.items || []).map((i) => (
          <li key={i}><button onClick={() => onPick(i)}>
            <Badge kind={X.kind(i)} />
            <span className="nm"><b><Hl text={X.name(i) + (X.cat(i) === 'method' ? '()' : '')} q={q} /></b><small>{X.container(i) || (X.cat(i) === 'pkg' ? 'package' : '')}{X.external(i) && <em className="ext">external</em>}</small></span>
            {X.cat(i) === 'method' && X.S.f[i] >= 0 && <span className="lno" title="Line">{X.S.l[i] + 1}</span>}
          </button></li>
        ))}
      </ul>
    </div>
  );
}

function FilesPane({ X, curFile, onOpen }) {
  const startDir = curFile != null ? dirOf(X.S.files[curFile]) : 'hibernate-core/src/main/java/org/hibernate';
  const [dir, setDir] = useState(startDir);
  useEffect(() => { if (curFile != null) setDir(dirOf(X.S.files[curFile])); }, [curFile, X]);
  const node = X.dirs.get(dir) || { dirs: new Set(), files: [] };
  const parts = dir.split('/');
  // Skip boring single-child folders when going down.
  const down = (d) => { let x = d, g = 0; while (g++ < 10) { const n = X.dirs.get(x); if (n && n.dirs.size === 1 && !n.files.length) x = [...n.dirs][0]; else break; } setDir(x); };
  return (
    <div className="pane">
      <div className="crumbs">
        <button onClick={() => setDir('')}>root</button>
        {parts.map((p, k) => p && <React.Fragment key={k}><span>/</span><button onClick={() => setDir(parts.slice(0, k + 1).join('/'))}>{p}</button></React.Fragment>)}
      </div>
      <ul className="list files">
        {dir && <li><button onClick={() => setDir(dirOf(dir))}><i className="fic up">↰</i><span className="nm"><b>..</b></span></button></li>}
        {[...node.dirs].sort().map((d) => <li key={d}><button onClick={() => down(d)}><i className="fic dir" /><span className="nm"><b>{base(d)}</b></span></button></li>)}
        {[...node.files].sort((a, b) => X.S.files[a].localeCompare(X.S.files[b])).map((fi) => (
          <li key={fi}><button className={fi === curFile ? 'on' : ''} onClick={() => onOpen(fi)}><i className="fic java">J</i><span className="nm"><b>{base(X.S.files[fi])}</b></span></button></li>
        ))}
      </ul>
    </div>
  );
}

function OutlinePane({ X, P, selG, onPick }) {
  if (!P) return <div className="pane"><p className="hint">Open a file to see its outline.</p></div>;
  const items = P.defs.filter((d) => d.ref >= 0 && ['type', 'method', 'field'].includes(X.cat(d.ref)));
  const inFile = new Set(items.map((d) => d.ref));
  const depth = (r) => { let k = 0, j = X.S.o[r], g = 0; while (j >= 0 && g++ < 10) { if (inFile.has(j)) k++; j = X.S.o[j]; } return k; };
  return (
    <div className="pane">
      <p className="count">{base(P.path)}: {items.length} symbols</p>
      <ul className="list outline">
        {items.map((d) => (
          <li key={d.ref}><button className={d.ref === selG ? 'on' : ''} style={{ paddingLeft: 10 + depth(d.ref) * 14 }} onClick={() => onPick(d)}>
            <Badge kind={X.kind(d.ref)} /><span className="nm"><b>{X.name(d.ref)}{X.cat(d.ref) === 'method' ? '()' : ''}</b></span><small className="lno">{d.line + 1}</small>
          </button></li>
        ))}
      </ul>
    </div>
  );
}

// ---------- symbol panel ----------
function Doc({ text }) {
  const { body, tags } = useMemo(() => parseDoc(text), [text]);
  const [more, setMore] = useState(false);
  if (!body.length && !tags.length) return null;
  const long = body.length > 3;
  const shown = more || !long ? body : body.slice(0, 2);
  const inline = (v) => v.split(/(`[^`]*`)/).map((x, k) => (x.startsWith('`') && x.endsWith('`') && x.length > 1 ? <code key={k}>{x.slice(1, -1)}</code> : x));
  return (
    <div className="doc">
      {shown.map((b, k) => (b.t === 'pre' ? <pre key={k}>{b.v}</pre> : <p key={k}>{inline(b.v)}</p>))}
      {long && <button className="lnk" onClick={() => setMore(!more)}>{more ? 'Show less' : 'Show full documentation'}</button>}
      {tags.length > 0 && (
        <dl className="tags">{tags.filter((t) => t.tag !== 'author' || more).slice(0, more ? 99 : 6).map((t, k) => <React.Fragment key={k}><dt>@{t.tag}</dt><dd>{inline(t.v)}</dd></React.Fragment>)}</dl>
      )}
    </div>
  );
}

function SymRow({ X, i, onGo, extra }) {
  return (
    <button className="symrow" onClick={() => onGo(i)}>
      <Badge kind={X.kind(i)} />
      <span className="nm"><b>{X.name(i)}{X.cat(i) === 'method' ? '()' : ''}</b><small>{X.container(i)}{X.external(i) && <em className="ext">external</em>}</small></span>
      {extra}
    </button>
  );
}

function TreeNode({ X, i, field, onGo, depth }) {
  const [open, setOpen] = useState(false);
  const det = useAsync(() => (open ? symDetail(i) : null), [open, i]);
  const kids = det.v && det.v[field] || [];
  return (
    <li>
      <div className="tn">
        <button className="tog" aria-label={open ? 'Collapse' : 'Expand'} onClick={() => setOpen(!open)} disabled={depth > 8}>{open ? '▾' : '▸'}</button>
        <SymRow X={X} i={i} onGo={onGo} />
      </div>
      {open && (det.loading ? <p className="muted sm">Loading…</p> : kids.length ? <ul className="tree">{kids.map((k) => <TreeNode key={k} X={X} i={k} field={field} onGo={onGo} depth={depth + 1} />)}</ul> : <p className="muted sm">None in this index</p>)}
    </li>
  );
}
function Tree({ X, ids, field, onGo, empty }) {
  if (!ids || !ids.length) return <p className="muted sm">{empty}</p>;
  return <ul className="tree">{ids.map((k) => <TreeNode key={k} X={X} i={k} field={field} onGo={onGo} depth={0} />)}</ul>;
}

function RefGroup({ X, fi, rows, name, open: open0, onRef, curFile }) {
  const [open, setOpen] = useState(open0);
  const P = useAsync(() => (open ? loadFile(fi) : null), [open, fi]);
  return (
    <details className="rg" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary><span className="rf">{base(X.S.files[fi])}{fi === curFile && <em className="here">this file</em>}</span><span className="rc">{rows.length}</span><small>{shortDir(dirOf(X.S.files[fi]))}</small></summary>
      {open && (
        <ul className="refs">
          {rows.map(([l, c], k) => {
            const t = P.v ? P.v.lines[l] || '' : '';
            const lead = t.length - t.trimStart().length;
            const cut = Math.max(lead, c - 40);
            const s = t.slice(cut, cut + 140);
            const a = c - cut, b = a + name.length;
            return (
              <li key={k}><button onClick={() => onRef(fi, l)}>
                <span className="lno">{l + 1}</span>
                <code>{P.v ? <>{cut > lead ? '…' : ''}{s.slice(0, a)}<mark>{s.slice(a, b)}</mark>{s.slice(b)}</> : 'Loading…'}</code>
              </button></li>
            );
          })}
        </ul>
      )}
    </details>
  );
}
function Refs({ X, triples, total, name, onRef, curFile }) {
  const groups = useMemo(() => {
    const m = new Map();
    for (let k = 0; k < triples.length; k += 3) { const f = triples[k]; if (!m.has(f)) m.set(f, []); m.get(f).push([triples[k + 1], triples[k + 2]]); }
    const g = [...m.entries()];
    g.sort((a, b) => (a[0] === curFile ? -1 : b[0] === curFile ? 1 : b[1].length - a[1].length));
    return g;
  }, [triples, curFile]);
  const [shown, setShown] = useState(25);
  if (!total) return <p className="muted sm">No references in hibernate-core.</p>;
  return (
    <>
      <p className="muted sm">{fmt(total)} {total === 1 ? 'reference' : 'references'} in {fmt(groups.length)}{triples.length / 3 < total ? '+' : ''} {groups.length === 1 && triples.length / 3 >= total ? 'file' : 'files'}{triples.length / 3 < total ? ` (first ${fmt(triples.length / 3)} listed)` : ''}</p>
      {groups.slice(0, shown).map(([fi, rows], k) => <RefGroup key={fi} X={X} fi={fi} rows={rows} name={name} open={k < 3} onRef={onRef} curFile={curFile} />)}
      {groups.length > shown && <button className="more" onClick={() => setShown(shown + 50)}>Show {Math.min(50, groups.length - shown)} more {Math.min(50, groups.length - shown) === 1 ? 'file' : 'files'}</button>}
    </>
  );
}

function Section({ title, count, children, open = true }) {
  return (
    <details className="sec" open={open}>
      <summary>{title}{count != null && <span className="cnt">{fmt(count)}</span>}</summary>
      <div className="secb">{children}</div>
    </details>
  );
}

function GlobalPanel({ X, i, P, curFile, goSym, goLoc, openCallChain }) {
  const det = useAsync(() => symDetail(i), [i]);
  const d = det.v || {};
  const k = X.kind(i), c = X.cat(i);
  const internal = !X.external(i);
  const hasDef = X.S.f[i] >= 0;
  const nm = X.name(i);
  const owner = X.S.o[i];
  const pkgFiles = useMemo(() => {
    if (c !== 'pkg') return [];
    const dir = X.pkgDir(X.S.n[i]);
    return dir ? X.dirs.get(dir).files : [];
  }, [X, i, c]);
  return (
    <div className="sym">
      <div className="symhead">
        <Badge kind={k} />
        <div>
          <h3>{nm}{c === 'method' ? '()' : ''}</h3>
          <p className="kindline">{(BADGE[k] || BADGE.Other)[1]}{owner >= 0 && <> in <button className="lnk" onClick={() => goSym(owner)}>{X.name(owner)}</button></>}{!internal && <em className="ext">external</em>}</p>
          {c !== 'pkg' && <p className="fq">{X.container(i)}</p>}
        </div>
      </div>
      {det.loading && <p className="muted sm">Loading…</p>}
      {det.err && <p className="err">{String(det.err.message || det.err)}</p>}
      {d.g && <Sig text={d.g} />}
      <div className="acts">
        {hasDef && <button className="pri" onClick={() => goLoc(X.S.f[i], X.S.l[i], i)}>Go to definition</button>}
        {d.m != null && <button onClick={() => openCallChain(d.m)}>Call chain</button>}
      </div>
      {!internal && c !== 'pkg' && <p className="note">Defined outside hibernate-core (JDK or a dependency). The index records where it is used, but has no source for it.</p>}
      {d.d && <Doc text={d.d} />}
      {hasDef && <Section title="Definition" open={true}><button className="loc" onClick={() => goLoc(X.S.f[i], X.S.l[i], i)}><span className="lno">{X.S.l[i] + 1}</span>{X.S.files[X.S.f[i]]}</button></Section>}
      {c === 'type' && (
        <>
          <Section title="Supertypes" count={(d.sp || []).length}><Tree X={X} ids={d.sp} field="sp" onGo={goSym} empty="Extends nothing in this index (java.lang.Object)." /></Section>
          <Section title={k === 'Interface' ? 'Implementations and subinterfaces' : 'Subclasses'} count={(d.sb || []).length}><Tree X={X} ids={d.sb} field="sb" onGo={goSym} empty="No subtypes in hibernate-core." /></Section>
        </>
      )}
      {c === 'method' && k !== 'Constructor' && (
        <>
          <Section title="Overrides" count={(d.ov || []).length} open={(d.ov || []).length > 0}><Tree X={X} ids={d.ov} field="ov" onGo={goSym} empty="Does not override another method." /></Section>
          <Section title={k === 'AbstractMethod' ? 'Implementations' : 'Overridden by'} count={(d.ob || []).length} open={(d.ob || []).length > 0}><Tree X={X} ids={d.ob} field="ob" onGo={goSym} empty="Not overridden in hibernate-core." /></Section>
        </>
      )}
      {c === 'pkg' && (
        <Section title="Files in this package" count={pkgFiles.length} open={pkgFiles.length > 0}>
          <ul className="list">{pkgFiles.map((fi) => <li key={fi}><button onClick={() => goLoc(fi, 0, null)}><i className="fic java">J</i><span className="nm"><b>{base(X.S.files[fi])}</b></span></button></li>)}</ul>
        </Section>
      )}
      {!det.loading && <Section title="References" count={d.rn || 0}><Refs key={i} X={X} triples={d.r || []} total={d.rn || 0} name={c === 'pkg' ? nm.slice(nm.lastIndexOf('.') + 1) : nm === X.S.n[i] ? nm : X.name(i)} onRef={(fi, l) => goLoc(fi, l, i)} curFile={curFile} /></Section>}
    </div>
  );
}

function LocalPanel({ P, k, goLoc }) {
  const [name, sig] = P.locals[k] || ['', ''];
  const rows = [];
  P.occ.forEach((oc, l) => oc && oc.forEach((o) => { if (o[2] === -(k + 1)) rows.push([l, o[0], o[3] & 1]); }));
  return (
    <div className="sym">
      <div className="symhead"><Badge kind="local" /><div><h3>{name || 'local'}</h3><p className="kindline">Local variable or parameter, visible only in {base(P.path)}</p></div></div>
      {sig && <Sig text={sig} />}
      <Section title="Occurrences in this file" count={rows.length}>
        <ul className="refs">{rows.map(([l, c, def], j) => {
          const t = P.lines[l] || '';
          return <li key={j}><button onClick={() => goLoc(P.fi, l, null, k)}><span className="lno">{l + 1}</span><code>{def ? <b className="defmark">def </b> : null}{t.trim().slice(0, 140)}</code></button></li>;
        })}</ul>
      </Section>
    </div>
  );
}

function Placeholder() {
  return (
    <div className="sym empty">
      <h3>Pick a symbol</h3>
      <p>Click any highlighted name in the code, or a search result. This panel then shows what SCIP knows about it:</p>
      <ul>
        <li>signature and documentation</li>
        <li>definition and every reference, with the source line</li>
        <li>supertypes, subtypes and implementations</li>
        <li>methods it overrides and that override it</li>
        <li>a link to its call chain</li>
      </ul>
      <p className="muted sm">Click a selected name a second time, or double-click, to jump to its definition.</p>
    </div>
  );
}

// ---------- hover card (mouse only) ----------
function HoverCard({ X, h, P }) {
  const det = useAsync(() => (h && h.r >= 0 ? symDetail(h.r) : null), [h && h.r]);
  if (!h) return null;
  let head, sig, doc;
  if (h.r < 0) { const [n, s] = P.locals[-(h.r + 1)] || []; head = <><Badge kind="local" /><b>{n}</b></>; sig = s; }
  else { head = <><Badge kind={X.kind(h.r)} /><b>{X.name(h.r)}</b><small>{X.container(h.r)}</small></>; sig = det.v && det.v.g; doc = det.v && det.v.d && parseDoc(det.v.d).body.find((b) => b.t === 'p'); }
  return (
    <div className="hover" style={{ left: h.x, top: h.y, bottom: h.yb }}>
      <div className="hh">{head}</div>
      {sig ? <Sig text={sig} /> : h.r >= 0 && det.loading ? <p className="muted sm">Loading…</p> : null}
      {doc && <p className="hd">{doc.v.length > 260 ? doc.v.slice(0, 260) + '…' : doc.v}</p>}
      <p className="hf">Click for references and hierarchy · click again for the definition</p>
    </div>
  );
}

// ---------- explorer ----------
export function CodeExplorer({ X, route, nav, openCallChain }) {
  const wide = useMedia('(min-width: 1280px)');
  const narrow = useMedia('(max-width: 860px)');
  const fine = useMedia('(hover: hover) and (pointer: fine)');
  const [tab, setTab] = useState('search');
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('all');
  const [listOpen, setListOpen] = useState(true);
  const [sheet, setSheet] = useState(false);
  const [selL, setSelL] = useState(null);
  const [hover, setHover] = useState(null);
  const hoverT = useRef(null);
  const codeBox = useRef(null);
  const [codeSeen, setCodeSeen] = useState(true);
  useEffect(() => { const el = codeBox.current; if (!el || !('IntersectionObserver' in window)) return; const io = new IntersectionObserver(([e]) => setCodeSeen(e.isIntersecting), { threshold: 0.15 }); io.observe(el); return () => io.disconnect(); }, [wide]);
  const inputRef = useRef(null);
  const { file, line = 0, sym = null, nonce } = route;
  const Pst = useAsync(() => (file != null ? loadFile(file) : null), [file]);
  const P = Pst.v && Pst.v.fi === file ? Pst.v : null;
  useEffect(() => { setSelL(route.local != null ? route.local : null); }, [route.local, file, nonce]);

  const scrollToCode = () => { if (narrow && codeBox.current) codeBox.current.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  const goLoc = useCallback((f, l, s, local) => {
    nav({ file: f, line: l, sym: s, local });
    if (!wide) setSheet(false);
    setListOpen(false);
    setTimeout(scrollToCode, 60);
  }, [nav, wide, narrow]); // eslint-disable-line
  const selectSym = useCallback((s) => { nav({ file, line, sym: s }, true); setSelL(null); setSheet(true); }, [nav, file, line]);
  const goSym = useCallback((s) => {
    if (!X.external(s) && X.S.f[s] >= 0) goLoc(X.S.f[s], X.S.l[s], s); else selectSym(s);
  }, [X, goLoc, selectSym]);
  const onPick = (i) => {
    if (X.cat(i) === 'pkg' || X.external(i)) { selectSym(i); setListOpen(false); }
    else goLoc(X.S.f[i], X.S.l[i], i);
  };
  const onSym = (r, l, isDef) => {
    setHover(null);
    if (r < 0) {
      const k = -(r + 1);
      if (selL === k && !isDef) {
        const d = P.occ.findIndex((oc) => oc && oc.some((o) => o[2] === r && (o[3] & 1)));
        if (d >= 0) { goLoc(file, d, null, k); return; }
      }
      setSelL(k); nav({ file, line, sym: null }, true); setSheet(true); return;
    }
    if (r === sym && !isDef && !X.external(r) && X.S.f[r] >= 0) { goLoc(X.S.f[r], X.S.l[r], r); return; }
    setSelL(null); nav({ file, line, sym: r }, true); setSheet(true);
  };
  const onHover = (r, el) => {
    if (!fine) return;
    clearTimeout(hoverT.current);
    hoverT.current = setTimeout(() => {
      const box = codeBox.current.getBoundingClientRect(), b = el.getBoundingClientRect();
      const x = Math.min(Math.max(8, b.left - box.left), box.width - 380);
      const below = b.top - box.top < 220;
      setHover({ r, x, y: below ? b.bottom - box.top + 6 : undefined, yb: below ? undefined : box.bottom - b.top + 6 });
    }, 350);
  };
  const onLeave = () => { clearTimeout(hoverT.current); setHover(null); };

  const panel = selL != null && P ? <LocalPanel P={P} k={selL} goLoc={goLoc} />
    : sym != null ? <GlobalPanel key={sym} X={X} i={sym} P={P} curFile={file} goSym={goSym} goLoc={goLoc} openCallChain={openCallChain} />
      : <Placeholder />;
  const hasSel = selL != null || sym != null;

  return (
    <div className={'cx' + (wide ? ' wide' : '') + (narrow ? ' narrow' : '')}>
      <aside className="side">
        <div className="sbox">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
          <input ref={inputRef} value={q} placeholder="Search symbols, e.g. SessionImpl" aria-label="Search symbols" autoComplete="off" spellCheck="false"
            onChange={(e) => { setQ(e.target.value); setTab('search'); setListOpen(true); }} onFocus={() => { setTab('search'); setListOpen(true); }} />
          {q && <button className="clr" aria-label="Clear search" onClick={() => setQ('')}>×</button>}
        </div>
        <div className="stabs" role="tablist">
          {[['search', 'Search'], ['files', 'Files'], ['outline', 'Outline']].map(([k, l]) => (
            <button key={k} role="tab" aria-selected={tab === k} className={tab === k && (listOpen || !narrow) ? 'on' : ''} onClick={() => { if (narrow && tab === k) setListOpen(!listOpen); else { setTab(k); setListOpen(true); } }}>{l}</button>
          ))}
        </div>
        {(listOpen || !narrow) && (
          <div className="sidebody">
            {tab === 'search' && <SearchPane X={X} q={q} setQ={setQ} filter={filter} setFilter={setFilter} onPick={onPick} inputRef={inputRef} />}
            {tab === 'files' && <FilesPane X={X} curFile={file} onOpen={(fi) => goLoc(fi, 0, null)} />}
            {tab === 'outline' && <OutlinePane X={X} P={P} selG={sym} onPick={(d) => goLoc(file, d.line, d.ref)} />}
          </div>
        )}
      </aside>
      <section className="center" ref={codeBox}>
        <div className="filebar">
          <button className="nb" aria-label="Back" onClick={() => history.back()}>‹</button>
          <button className="nb" aria-label="Forward" onClick={() => history.forward()}>›</button>
          {P ? <div className="path" title={P.path}><span className="pd">{shortDir(dirOf(P.path))}/</span><b>{base(P.path)}</b></div> : <div className="path">{file == null ? 'No file open' : 'Loading…'}</div>}
          {P && <span className="meta">{fmt(P.lines.length)} lines</span>}
        </div>
        {P ? <CodeView X={X} P={P} line={line} flashKey={nonce} selG={sym} selL={selL} onSym={onSym} onHover={onHover} onLeave={onLeave} />
          : <div className="code loading">{Pst.err ? <p className="err">{String(Pst.err.message)}</p> : <div className="spin" />}</div>}
        {hover && P && <HoverCard X={X} P={P} h={hover} />}
        <div className="legendc">
          <span><i className="s-type">Type</i></span><span><i className="s-method">method()</i></span><span><i className="s-field">field</i></span><span><i className="s-v">local</i></span><span><i className="t-k">keyword</i></span>
        </div>
      </section>
      {wide ? <aside className="panel">{panel}</aside> : (
        <>
          {hasSel && !sheet && codeSeen && <button className="fab" onClick={() => setSheet(true)}>Symbol details</button>}
          <div className={'sheet' + (sheet && hasSel ? ' open' : '')} aria-hidden={!(sheet && hasSel)}>
            <div className="sheethead"><span className="grip" /><button className="x" aria-label="Close details" onClick={() => setSheet(false)}>×</button></div>
            <div className="sheetbody">{hasSel ? panel : null}</div>
          </div>
          {sheet && hasSel && <div className="scrim" onClick={() => setSheet(false)} />}
        </>
      )}
    </div>
  );
}
