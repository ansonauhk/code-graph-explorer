import sqlite3, sys
db = sqlite3.connect(sys.argv[1])
def short(s): return s.split(' ',4)[-1]
def run(title, sql, *args):
    print("\n##", title)
    for row in db.execute(sql, args): print("  ", [short(x) if isinstance(x,str) and x.startswith('semanticdb') else x for x in row])

run("edges from DefaultOrderService#process(+1)", """
SELECT e.kind, d.scip_symbol, e.count FROM edge e JOIN symbol s ON s.id=e.src_id JOIN symbol d ON d.id=e.dst_id
WHERE s.scip_symbol LIKE '%DefaultOrderService#process(+1).' ORDER BY 1,2""")
run("type_parent", "SELECT a.scip_symbol,b.scip_symbol FROM type_parent t JOIN symbol a ON a.id=t.child_id JOIN symbol b ON b.id=t.parent_id")
run("method_override", "SELECT a.scip_symbol,b.scip_symbol FROM method_override t JOIN symbol a ON a.id=t.child_id JOIN symbol b ON b.id=t.parent_id")

CALLERS = """
WITH RECURSIVE walk(id, depth) AS (
  SELECT id, 0 FROM symbol WHERE scip_symbol = :sym
  UNION
  SELECT e.src_id, w.depth + 1
  FROM walk w
  JOIN dispatch_target dt ON dt.id = w.id          -- w itself + every method w overrides
  JOIN edge e ON e.dst_id = dt.target_id AND e.kind IN ('CALLS','INSTANTIATES')
  WHERE w.depth < :max_depth
)
SELECT s.scip_symbol, MIN(depth) FROM walk w JOIN symbol s ON s.id = w.id
GROUP BY s.id ORDER BY 2, 1 LIMIT :max_nodes"""
print("\n## callers of DefaultOrderService#process(+1), 3 hops")
for r in db.execute(CALLERS, {"sym":"semanticdb maven . . com/acme/order/DefaultOrderService#process(+1).","max_depth":3,"max_nodes":200}): print("  ", short(r[0]), r[1])

CALLEES = """
WITH RECURSIVE walk(id, depth, via) AS (
  SELECT id, 0, 'start' FROM symbol WHERE scip_symbol = :sym
  UNION
  SELECT nxt.id, w.depth + 1, nxt.via FROM walk w
  JOIN (
    SELECT e.src_id, e.dst_id AS id, 'static' AS via FROM edge e WHERE e.kind IN ('CALLS','INSTANTIATES')
    UNION ALL                                     -- possible runtime targets of a virtual call
    SELECT e.src_id, mo.child_id, 'dispatch' FROM edge e JOIN method_override mo ON mo.parent_id = e.dst_id
    WHERE e.kind = 'CALLS'
  ) nxt ON nxt.src_id = w.id
  WHERE w.depth < :max_depth
)
SELECT s.scip_symbol, MIN(depth), group_concat(DISTINCT via) FROM walk w JOIN symbol s ON s.id=w.id
GROUP BY s.id ORDER BY 2, 1 LIMIT :max_nodes"""
print("\n## callees of OrderController#handle(), 2 hops")
for r in db.execute(CALLEES, {"sym":"semanticdb maven . . com/acme/order/OrderController#handle().","max_depth":2,"max_nodes":200}): print("  ", short(r[0]), r[1], r[2])

run("class-level aggregation (internal only)", """
SELECT so.name AS from_class, dsto.name AS to_class, SUM(e.count) AS weight
FROM edge e
JOIN symbol s ON s.id = e.src_id JOIN symbol d ON d.id = e.dst_id
JOIN symbol so ON so.id = COALESCE(CASE WHEN s.kind='type' THEN s.id END, s.owner_id)
JOIN symbol dsto ON dsto.id = COALESCE(CASE WHEN d.kind='type' THEN d.id END, d.owner_id)
WHERE so.id <> dsto.id AND so.is_external = 0 AND dsto.is_external = 0
GROUP BY so.id, dsto.id ORDER BY weight DESC""")
run("stats", "SELECT * FROM ingest_stat")
run("externals referenced", "SELECT module, COUNT(*) FROM symbol WHERE is_external=1 GROUP BY module")
