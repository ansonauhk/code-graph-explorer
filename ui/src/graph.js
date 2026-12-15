// ---------- micro data: CSR adjacency + override closure (mirrors the SQL in the doc) ----------
export function csr(n, pairs, rev) {
  const deg = new Int32Array(n + 1);
  for (let i = 0; i < pairs.length; i += 2) deg[(rev ? pairs[i + 1] : pairs[i]) + 1]++;
  for (let i = 0; i < n; i++) deg[i + 1] += deg[i];
  const at = deg.slice(0, n), out = new Int32Array(pairs.length / 2);
  for (let i = 0; i < pairs.length; i += 2) { const a = rev ? pairs[i + 1] : pairs[i], b = rev ? pairs[i] : pairs[i + 1]; out[at[a]++] = b; }
  return (a) => out.subarray(deg[a], deg[a + 1]);
}
export function closure(next, start) {
  const seen = new Set(), st = [start];
  while (st.length) { const x = st.pop(); for (const y of next(x)) if (!seen.has(y) && y !== start) { seen.add(y); st.push(y); } }
  return [...seen];
}
export function prepMicro(m) {
  const n = m.methods.length;
  const types = m.types.map(([full, kind]) => ({ full, short: full.slice(full.lastIndexOf('.') + 1), kind }));
  const label = (i) => types[m.methods[i][0]].short + '#' + m.methods[i][1];
  const full = (i) => types[m.methods[i][0]].full + '#' + m.methods[i][1];
  const search = m.methods.map((x, i) => full(i).toLowerCase());
  return {
    n, types, label, full, search, typeOf: (i) => m.methods[i][0],
    out: csr(n, m.calls, false), inn: csr(n, m.calls, true),
    parents: csr(n, m.overrides, false), children: csr(n, m.overrides, true),
  };
}
export function walk(D, root, dir, depth, max, g) {
  let frontier = [root], truncated = false;
  const add = (id) => { if (g.nodes.has(id)) return true; if (g.nodes.size >= max) { truncated = true; return false; } g.nodes.set(id, {}); return true; };
  const edge = (s, t, dyn) => { if (s === t) return; const k = s + '>' + t; const e = g.edges.get(k); if (!e) g.edges.set(k, { s, t, dyn }); else if (!dyn) e.dyn = false; };
  add(root);
  for (let lvl = 0; lvl < depth; lvl++) {
    const next = [];
    for (const m of frontier) {
      if (dir === 'out') {
        for (const t of D.out(m)) {
          if (add(t)) { edge(m, t, false); next.push(t); }
          for (const d of closure(D.children, t)) if (add(d)) { edge(m, d, true); next.push(d); }
        }
      } else {
        for (const a of [m, ...closure(D.parents, m)]) for (const s of D.inn(a)) if (add(s)) { edge(s, m, a !== m); next.push(s); }
      }
    }
    frontier = next;
  }
  return truncated;
}

