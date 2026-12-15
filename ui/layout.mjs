// Precompute macro positions with ForceAtlas2 (run in CI, not in the browser).
import fs from 'node:fs';
import Graph from 'graphology';
import forceAtlas2 from 'graphology-layout-forceatlas2';
const m = JSON.parse(fs.readFileSync(process.argv[2]));
function lay(nodes, edges, iters) {
  const g = new Graph({ type: 'undirected', multi: false });
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  nodes.forEach((_, i) => g.addNode(i, { x: rnd() * 1000, y: rnd() * 1000 }));
  for (const [a, b, n] of edges) {
    if (a === b) continue;
    if (g.hasEdge(a, b)) g.updateEdgeAttribute(a, b, 'weight', w => w + n); else g.addEdge(a, b, { weight: n });
  }
  const settings = { ...forceAtlas2.inferSettings(g), barnesHutOptimize: nodes.length > 1000, edgeWeightInfluence: 0.5, outboundAttractionDistribution: true };
  const t = performance.now();
  forceAtlas2.assign(g, { iterations: iters, settings, getEdgeWeight: 'weight' });
  const ms = performance.now() - t;
  return { pos: nodes.map((_, i) => [Math.round(g.getNodeAttribute(i, 'x') * 10) / 10, Math.round(g.getNodeAttribute(i, 'y') * 10) / 10]), ms };
}
const c = lay(m.classes, m.classEdges, 300), p = lay(m.packages, m.packageEdges, 500);
m.classPos = c.pos; m.packagePos = p.pos;
fs.writeFileSync(process.argv[3], JSON.stringify(m));
console.log(`classes ${m.classes.length} nodes / ${m.classEdges.length} edges: ${(c.ms / 1000).toFixed(1)} s (300 iterations)`);
console.log(`packages ${m.packages.length} nodes / ${m.packageEdges.length} edges: ${(p.ms / 1000).toFixed(1)} s (500 iterations)`);
