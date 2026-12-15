import sqlite3, random, time, statistics, sys
db = sys.argv[1] if len(sys.argv) > 1 else 'graph.db'
c = sqlite3.connect(db)
CALLERS = """WITH RECURSIVE walk(id, depth) AS (
  SELECT ?1, 0
  UNION
  SELECT e.src_id, w.depth + 1 FROM walk w
  JOIN dispatch_target dt ON dt.id = w.id
  JOIN edge e ON e.dst_id = dt.target_id AND e.kind IN ('CALLS','INSTANTIATES')
  WHERE w.depth < ?2)
SELECT id, MIN(depth) FROM walk GROUP BY id LIMIT ?3"""
CALLEES = """WITH RECURSIVE walk(id, depth) AS (
  SELECT ?1, 0
  UNION
  SELECT e.dst_id, w.depth + 1 FROM walk w
  JOIN edge e ON e.src_id = w.id AND e.kind IN ('CALLS','INSTANTIATES')
  WHERE w.depth < ?2
  UNION
  SELECT dt.id, w.depth + 1 FROM walk w
  JOIN edge e ON e.src_id = w.id AND e.kind = 'CALLS'
  JOIN dispatch_target dt ON dt.target_id = e.dst_id AND dt.id <> dt.target_id
  WHERE w.depth < ?2)
SELECT id, MIN(depth) FROM walk GROUP BY id LIMIT ?3"""
ids = [r[0] for r in c.execute("SELECT id FROM symbol WHERE kind='method' AND is_external=0 ORDER BY id")]
random.seed(42)
sample = random.sample(ids, 100)
MAX = 500
for name, q in (('callers', CALLERS), ('callees', CALLEES)):
    for depth in (1, 2, 3):
        ts, sizes, trunc = [], [], 0
        for i in sample:
            t = time.perf_counter(); rows = c.execute(q, (i, depth, MAX + 1)).fetchall(); ts.append((time.perf_counter() - t) * 1000)
            sizes.append(len(rows)); trunc += len(rows) > MAX
        ts.sort()
        print(f"{name} depth={depth}: p50={ts[49]:.1f}ms p95={ts[94]:.1f}ms max={ts[-1]:.1f}ms median_nodes={sorted(sizes)[49]} truncated={trunc}/100")
