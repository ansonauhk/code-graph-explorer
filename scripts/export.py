"""Export graph.db into the static JSON the demo page loads (a stand-in for the API)."""
import sqlite3, json, sys, collections, re
db, out = sys.argv[1], sys.argv[2]
c = sqlite3.connect(db)

def top_level(sym):  # 'org/hibernate/Foo#Bar#' -> 'org/hibernate/Foo#'
    body = sym.split(' ', 4)[4]
    m = re.match(r'([^#]*?#)', body)
    return m.group(1) if m else None

types = c.execute("SELECT id, scip_symbol, package, scip_kind FROM symbol WHERE kind='type' AND is_external=0").fetchall()
tidx, tlist = {}, []
for i, (sid, sym, pkg, sk) in enumerate(types):
    body = sym.split(' ', 4)[4]
    tidx[sid] = i
    tlist.append([body.rstrip('#').replace('/', '.').replace('#', '$'), sk or ''])
meth = c.execute("""SELECT m.id, m.name, m.scip_symbol, m.owner_id, m.kind FROM symbol m
  WHERE m.kind IN ('method','constructor') AND m.is_external=0 AND m.owner_id IS NOT NULL""").fetchall()
midx, mlist = {}, []
for sid, name, sym, owner, kind in meth:
    if owner not in tidx: continue
    d = re.search(r'\((\+\d+)?\)\.$', sym)
    label = ('<init>' if kind == 'constructor' else name) + ('(' + (d.group(1) or '') + ')' if d else '()')
    midx[sid] = len(mlist); mlist.append([tidx[owner], label])
edges = [(midx[s], midx[d]) for s, d in c.execute(
    "SELECT src_id, dst_id FROM edge WHERE kind IN ('CALLS','INSTANTIATES')") if s in midx and d in midx]
over = [(midx[a], midx[b]) for a, b in c.execute("SELECT child_id, parent_id FROM method_override") if a in midx and b in midx]

# Macro aggregation: top-level classes and packages, counting call edges between them.
sym_of = {sid: sym for sid, sym, _, _ in types}
top = {}
for sid, sym, pkg, sk in types:
    top[sid] = top_level(sym)
cls_nodes = sorted({t for t in top.values() if t})
cidx = {t: i for i, t in enumerate(cls_nodes)}
cls_size = collections.Counter()
for sid, name, sym, owner, kind in meth:
    if owner in top and top[owner]: cls_size[cidx[top[owner]]] += 1
owner_of = {sid: owner for sid, name, sym, owner, kind in meth}
cw = collections.Counter()
for s, d, n in c.execute("SELECT src_id, dst_id, count FROM edge WHERE kind IN ('CALLS','INSTANTIATES')"):
    a, b = top.get(owner_of.get(s)), top.get(owner_of.get(d))
    if a and b and a != b: cw[(cidx[a], cidx[b])] += n
pkg_of_cls = [t.rsplit('/', 1)[0] if '/' in t else '' for t in cls_nodes]
pkgs = sorted(set(pkg_of_cls)); pidx = {p: i for i, p in enumerate(pkgs)}
pw = collections.Counter()
for (a, b), n in cw.items():
    pa, pb = pidx[pkg_of_cls[a]], pidx[pkg_of_cls[b]]
    if pa != pb: pw[(pa, pb)] += n
pk_size = collections.Counter(pidx[p] for p in pkg_of_cls)
area = lambda p: '.'.join(p.split('/')[:3])
macro = {
  'classes': [[t.rstrip('#').replace('/', '.'), pidx[pkg_of_cls[i]], cls_size[i]] for i, t in enumerate(cls_nodes)],
  'classEdges': [[a, b, n] for (a, b), n in cw.items()],
  'packages': [[p.replace('/', '.'), pk_size[i], area(p)] for i, p in enumerate(pkgs)],
  'packageEdges': [[a, b, n] for (a, b), n in pw.items()],
}
micro = {'types': tlist, 'methods': mlist, 'calls': [x for e in edges for x in e], 'overrides': [x for e in over for x in e]}
json.dump(macro, open(f'{out}/macro.json', 'w'), separators=(',', ':'))
json.dump(micro, open(f'{out}/micro.json', 'w'), separators=(',', ':'))
print('types', len(tlist), 'methods', len(mlist), 'calls', len(edges), 'overrides', len(over))
print('classes', len(cls_nodes), 'classEdges', len(cw), 'packages', len(pkgs), 'packageEdges', len(pw))
