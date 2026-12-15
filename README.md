# code-graph-explorer

A worked example of turning a SCIP index of a large Java codebase into an explorable code graph,
using Hibernate ORM's `hibernate-core` module (about 910,000 lines) as the test subject.

Live demo: https://ansonauhk.github.io/code-graph-explorer/

- **Code explorer** tab: the hibernate-core source with every symbol clickable. Symbol search over classes,
  methods, fields and packages (prefix, camel case, `Owner.member`), go to definition, find references with the
  source line, implementations and overrides in both directions, type hierarchy, hover with signature and Javadoc,
  a file outline and a folder browser. Data is exported from `index.scip` by `export-code/` (Go) into static shards.
- **Overview** tab: package and class dependency graph (Sigma.js + Graphology), layout precomputed with ForceAtlas2.
- **Call chain** tab: callers and callees of any method, 1 to 3 hops, with virtual dispatch shown as dashed edges
  (React Flow + ELK layered layout). Click a node to expand it.

The demo is static: the graph is exported to JSON at build time and queried in the browser with the same
dispatch rules as the SQL below. A production setup would serve these queries from SQLite behind an API.

## Pipeline

```
javac + SemanticDB plugin -> scip-java index-semanticdb -> index.scip -> ingest (Go) -> graph.db (SQLite)
                                                                              -> export.py -> JSON -> layout.mjs -> site/
index.scip + graph.db + source tree -> export-code (Go) -> site/data/code/ (symbols.json, s/, f/)
```

SCIP has no call edges. `ingest/` derives them: each non-local reference is attributed to the innermost
method/constructor definition whose `enclosing_range` contains it. Interface and parent-class dispatch comes from
`is_implementation` relationships, keeping a method pair only when the class hierarchy confirms the direction.

## Measured on hibernate-core (4 CPUs, 15 GB RAM, one run each)

| Step | Result |
| --- | --- |
| Source | 6,667 files / 908,586 lines in src/main/java, plus 345 generated files |
| compileJava without / with SemanticDB plugin | 113 s / 131 s |
| SemanticDB -> index.scip | 175 MB of SemanticDB, 24 s, index.scip 187 MB |
| Ingest | 11-13 s, 195 MB peak RSS, graph.db 83 MB |
| Occurrences | 1,611,412, of which 389,670 (24.2%) local |
| Internal symbols | 120,057 (9,292 external) |
| Edges | CALLS 163,335, INSTANTIATES 22,880, REFERENCES_TYPE 273,536, ACCESSES_FIELD 96,334 |
| callers depth 1/2/3, p95 | 0.1 / 0.3 / 0.8 ms (100 random methods, max 500 nodes) |
| callees depth 1/2/3, p95 | 0.2 / 0.6 / 1.4 ms |
| ForceAtlas2, class graph (6,680 nodes) | 12.5 s at build time |

Two issues found on real code and fixed in `ingest/`:

1. Annotation arguments such as `@Incubating(since = "...")` reference the annotation's element method and were
   counted as calls. Annotation types (SCIP kind Interface with `@interface` in the signature) are now marked, and
   CALLS edges to their elements are dropped (2,422 on hibernate-core).
2. The callees query with dispatch written as a `UNION ALL` subquery took about 470 ms; a recursive CTE with two
   recursive arms (see `scripts/bench.py`) takes 0.1 ms p50 with identical results.

## Reproduce

1. Clone hibernate/hibernate-orm. Gradle needs JDK 25 to run (the code targets release 17).
2. Edit the paths in `scripts/semanticdb.init.gradle`, then
   `./gradlew :hibernate-core:compileJava --rerun -I scripts/semanticdb.init.gradle`.
3. `java -Xmx8g -cp "<scip-java 0.12.3 jars>/*" com.sourcegraph.scip_java.ScipJava index-semanticdb --cwd <repo> --output index.scip <semanticdb-out>`
4. `cd ingest && go build -o ingest . && ./ingest index.scip graph.db`
5. `python3 scripts/bench.py graph.db` for query timings.
6. `python3 scripts/export.py graph.db ui/data`, then `node ui/layout.mjs ui/data/macro.json ui/data/macro.json`.
7. `cd ui && npm ci && npx esbuild src/app.jsx --bundle --minify --format=iife --outfile=dist/app.js --define:process.env.NODE_ENV='"production"'`
   and serve `site/index.html` next to `app.js`, `app.css` and `data/`. `node test.mjs` checks the JS graph walk.

Other files: `scripts/q.py` (example queries), `scripts/Dump.java` (prints raw SCIP occurrences),
`sample/` (small Java sources covering interfaces, overrides, lambdas, anonymous classes, records, Lombok).

## Known limits

- Reflection, Spring DI, dynamic proxies and AOP are invisible to SCIP.
- Dispatch edges are an over-approximation: every override is a possible target.
- Lambdas and anonymous classes are folded into their enclosing named method.
- Method references (`a::b`) look the same as calls.
- With the Gradle-injected plugin, project symbols come out as `semanticdb maven . .` without Maven coordinates.

Hibernate ORM is licensed under the Apache License 2.0; the JSON in `site/data` contains only symbol names derived from it.
