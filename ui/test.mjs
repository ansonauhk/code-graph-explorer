import fs from 'fs';
import ELK from 'elkjs/lib/elk.bundled.js';
import Graph from 'graphology';
import { prepMicro, walk } from './src/graph.js';
const raw = JSON.parse(fs.readFileSync('data/micro.json'));
const M = JSON.parse(fs.readFileSync('data/macro.json'));
let t = performance.now(); const D = prepMicro(raw); console.log('prep ms', (performance.now()-t).toFixed(0), 'methods', D.n);
const find = (s) => D.search.findIndex((x) => x === s.toLowerCase());
const r = find('org.hibernate.internal.SessionImpl#fireMerge()');
console.log('fireMerge idx', r, r>=0 && D.label(r));
const chk = find('org.hibernate.internal.SessionImpl#checkNoUnresolvedActionsAfterOperation()');
let g = { nodes: new Map(), edges: new Map() };
walk(D, chk, 'in', 1, 120, g); console.log('callers of checkNoUnresolved:', [...g.nodes.keys()].filter(x=>x!==chk).map(D.label));
const cnp = find('org.hibernate.engine.internal.StatefulPersistenceContext#clearNullProperties()');
g = { nodes: new Map(), edges: new Map() }; walk(D, cnp, 'in', 1, 120, g); console.log('callers of clearNullProperties:', [...g.nodes.keys()].filter(x=>x!==cnp).map(D.label));
// ego both, depth 2 from fireMerge
g = { nodes: new Map(), edges: new Map() };
const tr1 = walk(D, r, 'out', 2, 120, g), tr2 = walk(D, r, 'in', 2, 120, g);
console.log('fireMerge ego d2', g.nodes.size, 'nodes', g.edges.size, 'edges', 'dyn', [...g.edges.values()].filter(e=>e.dyn).length, 'trunc', tr1, tr2);
const elk = new ELK(); t = performance.now();
const res = await elk.layout({ id:'g', layoutOptions:{'elk.algorithm':'layered','elk.direction':'RIGHT','elk.edgeRouting':'SPLINES'}, children:[...g.nodes.keys()].map(id=>({id:String(id),width:200,height:46})), edges:[...g.edges.values()].map((e,i)=>({id:'e'+i,sources:[String(e.s)],targets:[String(e.t)]})) });
console.log('elk ms', (performance.now()-t).toFixed(0), 'positioned', res.children.filter(c=>Number.isFinite(c.x)).length);
// worst case: most-called method
let best=-1,bn=0; for(let i=0;i<D.n;i++){const k=D.inn(i).length; if(k>bn){bn=k;best=i}}
g = { nodes: new Map(), edges: new Map() }; t=performance.now(); walk(D,best,'out',3,120,g); walk(D,best,'in',3,120,g);
console.log('hub', D.label(best), bn, '->', g.nodes.size, 'nodes walk ms', (performance.now()-t).toFixed(1));
t = performance.now();
await elk.layout({ id:'g', layoutOptions:{'elk.algorithm':'layered','elk.direction':'RIGHT','elk.edgeRouting':'SPLINES'}, children:[...g.nodes.keys()].map(id=>({id:String(id),width:200,height:46})), edges:[...g.edges.values()].map((e,i)=>({id:'e'+i,sources:[String(e.s)],targets:[String(e.t)]})) });
console.log('elk hub ms', (performance.now()-t).toFixed(0), 'edges', g.edges.size);
// macro graph builds without duplicate-edge errors
const G = new Graph({type:'directed'}); M.classes.forEach((c,i)=>G.addNode('c'+i,{x:M.classPos[i][0],y:M.classPos[i][1]})); M.classEdges.forEach(([a,b])=>G.addEdge('c'+a,'c'+b));
const P = new Graph({type:'directed'}); M.packages.forEach((p,i)=>P.addNode('p'+i)); M.packageEdges.forEach(([a,b])=>P.addEdge('p'+a,'p'+b));
console.log('macro ok', G.order, G.size, P.order, P.size, 'selfloops', M.classEdges.filter(([a,b])=>a===b).length);
console.log('class->micro search example', D.search.filter(s=>s.startsWith('org.hibernate.internal.sessionimpl#')).length);
