// Data layer for the code explorer: a global symbol table (search index) plus
// lazily fetched per-file and per-symbol shards exported from index.scip.
const BASE = 'data/code/';
const cache = new Map();
export function getJSON(path) {
  if (!cache.has(path)) {
    const p = fetch(BASE + path).then((r) => { if (!r.ok) throw new Error(path + ' ' + r.status); return r.json(); });
    p.catch(() => cache.delete(path));
    cache.set(path, p);
  }
  return cache.get(path);
}

export const CAT = {
  Class: 'type', Interface: 'type', Enum: 'type', Annotation: 'type', Type: 'type',
  Method: 'method', AbstractMethod: 'method', StaticMethod: 'method', Constructor: 'method',
  Field: 'field', StaticField: 'field', Package: 'pkg', TypeParameter: 'tparam', Other: 'other',
};
export const BADGE = {
  Class: ['C', 'Class'], Interface: ['I', 'Interface'], Enum: ['E', 'Enum'], Annotation: ['@', 'Annotation'], Type: ['T', 'Type'],
  Method: ['m', 'Method'], AbstractMethod: ['m', 'Abstract method'], StaticMethod: ['m', 'Static method'], Constructor: ['c', 'Constructor'],
  Field: ['f', 'Field'], StaticField: ['f', 'Static field'], Package: ['p', 'Package'], TypeParameter: ['T', 'Type parameter'], Other: ['?', 'Symbol'],
  local: ['v', 'Local variable or parameter'],
};

function humps(s) {
  let out = s[0] || '';
  for (let i = 1; i < s.length; i++) {
    const c = s[i];
    if ((c >= 'A' && c <= 'Z' && !(s[i - 1] >= 'A' && s[i - 1] <= 'Z')) || (s[i - 1] === '_' && c !== '_')) out += c;
  }
  return out.toLowerCase();
}

export function prepIndex(S) {
  const N = S.n.length;
  const kind = (i) => S.kinds[S.k[i]];
  const cat = (i) => CAT[kind(i)] || 'other';
  // Packages have no file of their own, so a package counts as internal when some indexed folder holds it.
  const pkgHere = new Set();
  S.files.forEach((p) => { const parts = p.split('/').slice(0, -1); for (let d = 0; d < parts.length; d++) pkgHere.add(parts.slice(d).join('.')); });
  const external = (i) => S.f[i] < 0 && !(S.kinds[S.k[i]] === 'Package' && pkgHere.has(S.n[i]));
  const name = (i) => (S.n[i] === '<init>' && S.o[i] >= 0 ? S.n[S.o[i]] : S.n[i]);
  const lower = new Array(N), hump = new Array(N);
  for (let i = 0; i < N; i++) { const nm = name(i); lower[i] = nm.toLowerCase(); hump[i] = humps(nm); }
  const pkgOf = (i) => { let j = i, guard = 0; while (S.o[j] >= 0 && guard++ < 20) j = S.o[j]; return S.p[j] >= 0 ? S.pkgs[S.p[j]] : ''; };
  const ownerChain = (i) => { const parts = []; let j = S.o[i], guard = 0; while (j >= 0 && guard++ < 20) { parts.unshift(S.n[j]); j = S.o[j]; } return parts.join('.'); };
  const container = (i) => {
    if (kind(i) === 'Package') return '';
    const oc = ownerChain(i), p = pkgOf(i);
    return oc ? (p ? p + '.' : '') + oc : p;
  };
  const fqn = (i) => (kind(i) === 'Package' ? S.n[i] : (container(i) ? container(i) + '.' : '') + name(i));
  const contLower = new Map();
  const cl = (i) => { let v = contLower.get(i); if (v == null) { v = container(i).toLowerCase(); contLower.set(i, v); } return v; };

  // Folder index for the Files tab.
  const dirs = new Map();
  S.files.forEach((p, fi) => {
    const parts = p.split('/');
    for (let d = 0; d < parts.length; d++) {
      const dir = parts.slice(0, d).join('/');
      if (!dirs.has(dir)) dirs.set(dir, { dirs: new Set(), files: [] });
      if (d === parts.length - 1) dirs.get(dir).files.push(fi);
      else dirs.get(dir).dirs.add(parts.slice(0, d + 1).join('/'));
    }
  });
  const pkgDir = (pkg) => {
    const tail = '/' + pkg.replace(/\./g, '/');
    for (const d of dirs.keys()) if (d.endsWith(tail) && dirs.get(d).files.length) return d;
    return null;
  };

  const W = { type: 0, method: 0.35, field: 0.55, pkg: 0.6 };
  function search(q, filter, limit = 60) {
    q = q.trim();
    if (!q) return { total: 0, items: [] };
    let own = '', mem = q;
    const m = q.match(/^(.+)[#.]([^#.]*)$/);
    if (m) { own = m[1].toLowerCase().replace(/#/g, '.'); mem = m[2]; }
    const t = mem.toLowerCase(), ql = q.toLowerCase().replace(/#/g, '.');
    const hits = [];
    for (let i = 0; i < N; i++) {
      const c = cat(i);
      if (c === 'tparam' || c === 'other') continue;
      if (filter !== 'all' && filter !== c) continue;
      const L = lower[i];
      let s = null;
      // A dotted query can name a package in full, such as org.hibernate.engine.
      if (c === 'pkg' && own) { if (L === ql) s = -0.6; else if (L.startsWith(ql)) s = -0.3; else if (L.includes(ql)) s = 3; }
      if (s == null) {
        if (!t) s = 1.5;
        else if (L === t) s = 0;
        else if (L.startsWith(t)) s = 1;
        else if (t.length > 1 && hump[i].startsWith(t)) s = 2;
        else if (t.length > 1 && L.includes(t)) s = 3;
        else continue;
      }
      if (own && !(c === 'pkg' && s < 3)) { const C = c === 'pkg' ? L : cl(i); if (!C.includes(own)) continue; }
      s += (W[c] ?? 1) + (S.n[i] === '<init>' ? 0.15 : 0) + (external(i) ? 1.5 : 0) + Math.min(L.length, 60) * 0.004;
      hits.push([s, i]);
    }
    hits.sort((a, b) => a[0] - b[0]);
    return { total: hits.length, items: hits.slice(0, limit).map((h) => h[1]) };
  }
  return { S, N, kind, cat, external, name, fqn, container, pkgOf, search, dirs, pkgDir, internal: S.internal, lower };
}

export async function symDetail(i) {
  const shard = await getJSON('s/' + (i >> 8) + '.json');
  return shard[i] || {};
}

// ---------- files ----------
const KW = new Set('abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while var record yield sealed permits non-sealed true false null'.split(' '));

// Lexer state: 0 code, 1 block comment, 2 text block.
export function lexLine(s, st) {
  const toks = [];
  let i = 0;
  const n = s.length;
  const push = (a, b, c) => { if (b > a) toks.push([a, b, c]); };
  while (i < n) {
    if (st === 1) { const e = s.indexOf('*/', i); if (e < 0) { push(i, n, 'c'); return [toks, 1]; } push(i, e + 2, 'c'); i = e + 2; st = 0; continue; }
    if (st === 2) { const e = s.indexOf('"""', i); if (e < 0) { push(i, n, 's'); return [toks, 2]; } push(i, e + 3, 's'); i = e + 3; st = 0; continue; }
    const c = s[i];
    if (c === '/' && s[i + 1] === '/') { push(i, n, 'c'); return [toks, 0]; }
    if (c === '/' && s[i + 1] === '*') { st = 1; const e = s.indexOf('*/', i + 2); if (e < 0) { push(i, n, 'c'); return [toks, 1]; } push(i, e + 2, 'c'); i = e + 2; st = 0; continue; }
    if (c === '"' && s.startsWith('"""', i)) { const e = s.indexOf('"""', i + 3); if (e < 0) { push(i, n, 's'); return [toks, 2]; } push(i, e + 3, 's'); i = e + 3; continue; }
    if (c === '"' || c === "'") { let j = i + 1; while (j < n && s[j] !== c) j += s[j] === '\\' ? 2 : 1; push(i, Math.min(n, j + 1), 's'); i = j + 1; continue; }
    if (c === '@' && /[A-Za-z]/.test(s[i + 1] || '')) { let j = i + 1; while (j < n && /[\w.]/.test(s[j])) j++; push(i, j, 'a'); i = j; continue; }
    if (/[0-9]/.test(c)) { let j = i + 1; while (j < n && /[\w.]/.test(s[j])) j++; push(i, j, 'n'); i = j; continue; }
    if (/[A-Za-z_$]/.test(c)) { let j = i + 1; while (j < n && /[\w$]/.test(s[j])) j++; const w = s.slice(i, j); if (KW.has(w)) push(i, j, 'k'); i = j; continue; }
    i++;
  }
  return [toks, st];
}

export async function loadFile(fi) {
  const F = await getJSON('f/' + fi + '.json');
  if (F._prep) return F._prep;
  const lines = F.s.replace(/\r\n?/g, '\n').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const occ = new Array(lines.length);
  const defs = [];
  const o = F.o;
  for (let k = 0; k < o.length; k += 5) {
    const l = o[k];
    if (l >= lines.length) continue;
    (occ[l] || (occ[l] = [])).push([o[k + 1], o[k + 2], o[k + 3], o[k + 4]]);
    if (o[k + 4] & 1) defs.push({ ref: o[k + 3], line: l, col: o[k + 1] });
  }
  const encEnd = new Map();
  for (let k = 0; k < F.e.length; k += 2) encEnd.set(F.e[k], F.e[k + 1]);
  const st = new Uint8Array(lines.length + 1);
  let maxw = 0;
  for (let l = 0; l < lines.length; l++) {
    st[l + 1] = lexLine(lines[l], st[l])[1];
    const s = lines[l]; let w = 0; for (let j = 0; j < s.length; j++) w += s[j] === '\t' ? 4 - (w % 4) : 1;
    if (w > maxw) maxw = w;
  }
  const P = { fi, path: F.p, lines, occ, defs, locals: F.L, encEnd, st, maxw, tokCache: new Map() };
  F._prep = P;
  return P;
}

// Light javadoc to HTML-free blocks: returns [{t:'p'|'tags'|'pre', ...}]
export function parseDoc(d) {
  if (!d) return { body: [], tags: [] };
  let s = d.replace(/\{@(?:code|literal)\s+([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g, '`$1`')
    .replace(/\{@(?:link|linkplain)\s+([^}\s]+)(?:\s+([^}]*))?\}/g, (_, a, b) => '`' + (b || a.replace(/^#/, '').replace('#', '.')) + '`')
    .replace(/\{@inheritDoc\}/g, '(inherited documentation)')
    .replace(/\{@value\s*([^}]*)\}/g, '`$1`');
  const lines = s.split('\n').map((x) => x.replace(/^ ?/, ''));
  const tagStart = lines.findIndex((x) => /^@\w+/.test(x.trim()));
  const bodyLines = tagStart >= 0 ? lines.slice(0, tagStart) : lines;
  const tagLines = tagStart >= 0 ? lines.slice(tagStart) : [];
  const text = bodyLines.join('\n');
  const body = [];
  for (const part of text.split(/<pre>|<\/pre>/i).map((x, i) => [x, i % 2 === 1])) {
    const [x, pre] = part;
    if (pre) { body.push({ t: 'pre', v: x.replace(/^\n|\n\s*$/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\{@code\s*/g, '') }); continue; }
    const clean = x.replace(/<li>/gi, '\n• ').replace(/<\/?(p|ul|ol|br\s*\/?)>/gi, '\n\n').replace(/<\/?[a-z][^>]*>/gi, '')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
    for (const para of clean.split(/\n\s*\n/)) { const v = para.replace(/\s*\n\s*/g, ' ').replace(/ • /g, '\n• ').trim(); if (v) body.push({ t: 'p', v }); }
  }
  const tags = [];
  let cur = null;
  for (const x of tagLines) {
    const m = x.trim().match(/^@(\w+)\s*(.*)$/);
    if (m) { cur = { tag: m[1], v: m[2] }; tags.push(cur); } else if (cur) cur.v += ' ' + x.trim();
  }
  for (const t of tags) t.v = t.v.replace(/<\/?[a-z][^>]*>/gi, '').trim();
  return { body, tags };
}
