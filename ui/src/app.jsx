import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { createRoot } from 'react-dom/client';
import { ReactFlow, ReactFlowProvider, Background, Controls, Handle, Position, MarkerType, useReactFlow } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import ELK from 'elkjs/lib/elk.bundled.js';
import Graph from 'graphology';
import Sigma from 'sigma';

const $ = (s) => document.querySelector(s);
const PALETTE = ['#e3120b', '#2e6f8e', '#d49b00', '#3a9b5c', '#8a4fb8', '#e0701b', '#17a2a2', '#b5447a', '#6d7f1f', '#4a6fd1'];
const GREY = '#9aa3a8';

function isDark() {
  const t = document.documentElement.dataset.theme;
  if (t === 'dark') return true;
  if (t === 'light') return false;
  return matchMedia('(prefers-color-scheme: dark)').matches;
}
function useDark() {
  const [d, setD] = useState(isDark());
  useEffect(() => {
    const f = () => setD(isDark());
    const mo = new MutationObserver(f); mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const mq = matchMedia('(prefers-color-scheme: dark)'); mq.addEventListener('change', f);
    return () => { mo.disconnect(); mq.removeEventListener('change', f); };
  }, []);
  return d;
}

async function load(url, onBytes) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(url + ' ' + r.status);
  const rd = r.body.getReader(); const parts = []; let n = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); n += value.length; onBytes(n); }
  const buf = new Uint8Array(n); let o = 0; for (const p of parts) { buf.set(p, o); o += p.length; }
  return JSON.parse(new TextDecoder().decode(buf));
}

import { prepMicro, walk } from './graph.js';
import { Canvas2D, hasWebGL } from './canvas2d.js';
const WEBGL = typeof document !== 'undefined' && hasWebGL();

const elk = new ELK();
async function layout(D, g, root) {
  const children = [...g.nodes.keys()].map((id) => ({ id: String(id), width: Math.max(150, Math.min(340, 24 + 7.2 * Math.max(D.label(id).length, D.types[0] && 10))), height: 46 }));
  const edges = [...g.edges.values()].map((e, i) => ({ id: 'e' + i, sources: [String(e.s)], targets: [String(e.t)] }));
  const res = await elk.layout({ id: 'g', layoutOptions: { 'elk.algorithm': 'layered', 'elk.direction': 'RIGHT', 'elk.layered.spacing.nodeNodeBetweenLayers': '70', 'elk.spacing.nodeNode': '14', 'elk.edgeRouting': 'SPLINES' }, children, edges });
  return res.children.map((c) => ({ id: c.id, type: 'm', position: { x: c.x, y: c.y }, data: { id: +c.id, root: +c.id === root, label: D.label(+c.id), full: D.full(+c.id), w: c.width } }));
}

function MNode({ data }) {
  const i = data.label.indexOf('#');
  return (
    <div className={'mn' + (data.root ? ' root' : '')} style={{ width: data.w }} title={data.full}>
      <Handle type="target" position={Position.Left} />
      <small>{data.label.slice(0, i)}</small>
      <b>{data.label.slice(i + 1)}</b>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}
const nodeTypes = { m: MNode };

function Micro({ D, pick, dark }) {
  const rf = useReactFlow();
  const [q, setQ] = useState('');
  const [root, setRoot] = useState(null);
  const [dir, setDir] = useState('both');
  const [depth, setDepth] = useState(2);
  const [max] = useState(120);
  const [nodes, setNodes] = useState([]);
  const [edges, setEdges] = useState([]);
  const [info, setInfo] = useState('');
  const gRef = useRef(null);
  const flowBox = useRef(null);
  const choose = (i) => {
    setRoot(i);
    if (matchMedia('(max-width: 820px)').matches) setTimeout(() => flowBox.current && flowBox.current.scrollIntoView({ behavior: 'smooth', block: 'start' }), 150);
  };

  useEffect(() => {
    if (pick) { setQ(pick.q); if (pick.root != null) setRoot(pick.root); }
  }, [pick]);

  const results = useMemo(() => {
    const toks = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!toks.length) return [];
    const r = [];
    for (let i = 0; i < D.n && r.length < 400; i++) if (toks.every((t) => D.search[i].includes(t))) r.push(i);
    r.sort((a, b) => D.search[a].length - D.search[b].length);
    return r.slice(0, 40);
  }, [q, D]);

  const render = useCallback(async (g, focus) => {
    const ns = await layout(D, g, focus);
    const es = [...g.edges.values()].map((e) => ({
      id: e.s + '>' + e.t, source: String(e.s), target: String(e.t),
      style: e.dyn ? { strokeDasharray: '5 4' } : undefined,
      markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
    }));
    setNodes(ns); setEdges(es);
    requestAnimationFrame(() => rf.fitView({ padding: 0.12, duration: 300 }));
  }, [D, rf]);

  useEffect(() => {
    if (root == null) return;
    const g = { nodes: new Map(), edges: new Map() };
    let tr = false;
    if (dir !== 'in') tr = walk(D, root, 'out', depth, max, g) || tr;
    if (dir !== 'out') tr = walk(D, root, 'in', depth, max, g) || tr;
    gRef.current = g;
    setInfo(`${g.nodes.size} methods, ${g.edges.size} edges` + (tr ? `, capped at ${max} nodes` : ''));
    render(g, root);
  }, [root, dir, depth, max, D, render]);

  const expand = useCallback((id) => {
    const g = gRef.current; if (!g) return;
    const before = g.nodes.size;
    walk(D, id, 'out', 1, g.nodes.size + 40, g);
    walk(D, id, 'in', 1, g.nodes.size + 40, g);
    setInfo(`${g.nodes.size} methods, ${g.edges.size} edges (expanded ${D.label(id)}, ${g.nodes.size - before} added)`);
    render(g, root);
  }, [D, render, root]);

  return (
    <div className="micro">
      <aside>
        <label htmlFor="q">Search methods</label>
        <input id="q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. SessionImpl fireMerge" autoComplete="off" />
        <ul className="res">
          {results.map((i) => (
            <li key={i}><button className={i === root ? 'on' : ''} onClick={() => choose(i)} title={D.full(i)}>{D.label(i)}</button></li>
          ))}
          {q && !results.length && <li className="muted">No matching methods</li>}
        </ul>
        <div className="ctl">
          <label htmlFor="dir">Direction</label>
          <select id="dir" value={dir} onChange={(e) => setDir(e.target.value)}>
            <option value="both">callers + callees</option>
            <option value="in">Callers only</option>
            <option value="out">Callees only</option>
          </select>
          <label htmlFor="depth">Depth</label>
          <select id="depth" value={depth} onChange={(e) => setDepth(+e.target.value)}>
            {[1, 2, 3].map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
        </div>
        <p className="muted">{root == null ? 'Pick a method to start.' : info}</p>
        <p className="muted">Click or tap a node to expand one more hop. Pinch or use the + and − buttons to zoom. Dashed edges are dynamic dispatch through an interface or superclass.</p>
      </aside>
      <div className="flow" ref={flowBox}>
        <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} colorMode={dark ? 'dark' : 'light'}
          onNodeClick={(_, n) => expand(n.data.id)} nodesDraggable={true} minZoom={0.1} proOptions={{ hideAttribution: false }}>
          <Background gap={24} />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
    </div>
  );
}

// ---------- macro: Sigma with precomputed ForceAtlas2 positions ----------
function Macro({ M, onClass, dark }) {
  const box = useRef(null);
  const [level, setLevel] = useState('package');
  const [find, setFind] = useState('');
  const sig = useRef(null);
  const [fail, setFail] = useState(null);
  const [sel, setSel] = useState(null);
  const [gver, setGver] = useState(0);
  const selRef = useRef(null);
  selRef.current = sel;
  const open = useCallback((full) => {
    setSel(null);
    if (level === 'package') { setLevel('class'); setFind(full + '.'); } else onClass(full);
  }, [level, onClass]);
  const openRef = useRef(open);
  openRef.current = open;
  const areas = useMemo(() => {
    const cnt = new Map();
    M.packages.forEach(([, size, area]) => cnt.set(area, (cnt.get(area) || 0) + size));
    return [...cnt.entries()].sort((a, b) => b[1] - a[1]).slice(0, PALETTE.length).map(([a], i) => [a, PALETTE[i]]);
  }, [M]);
  const colorOf = useMemo(() => { const m = new Map(areas); return (a) => m.get(a) || GREY; }, [areas]);

  useEffect(() => {
    const g = new Graph({ type: 'directed' });
    const ink = dark ? '#e8edf0' : '#121212';
    const edgeCol = dark ? 'rgba(200,215,225,0.07)' : 'rgba(30,50,60,0.06)';
    // Node sizes are in screen pixels, so shrink them on narrow screens to keep the layout readable.
    const k = Math.min(1, Math.max(0.45, (box.current.clientWidth || 1000) / 1000));
    if (level === 'package') {
      M.packages.forEach(([name, size, area], i) => g.addNode('p' + i, { x: M.packagePos[i][0], y: M.packagePos[i][1], size: (2 + Math.sqrt(size) * 1.6) * k, color: colorOf(area), label: name.replace(/^org\.hibernate\./, ''), full: name }));
      M.packageEdges.forEach(([a, b, n]) => g.addEdge('p' + a, 'p' + b, { size: Math.min(4, 0.3 + Math.log10(n)), color: edgeCol }));
    } else {
      M.classes.forEach(([name, p, size], i) => g.addNode('c' + i, { x: M.classPos[i][0], y: M.classPos[i][1], size: (1.5 + Math.sqrt(size) * 0.7) * k, color: colorOf(M.packages[p][2]), label: name.slice(name.lastIndexOf('.') + 1), full: name }));
      M.classEdges.forEach(([a, b, n]) => g.addEdge('c' + a, 'c' + b, { size: 0.4, color: edgeCol }));
    }
    const click = (node) => openRef.current(g.getNodeAttribute(node, 'full'));
    // Touch: first tap selects and highlights, a second tap on the same node opens it.
    const tap = (node) => {
      const cur = selRef.current;
      if (node != null && cur && cur.node === node) { click(node); return; }
      setSel(node == null ? null : { node, full: g.getNodeAttribute(node, 'full') });
      if (sig.current) sig.current.highlight(node);
    };
    setSel(null);
    setFail(null);
    if (!WEBGL) {
      const c2 = new Canvas2D(g, box.current, { dark, onClick: click, onTap: tap, labelMin: level === 'package' ? 7 : 9 });
      sig.current = { g, focus: (n, ratio) => c2.focus(n, 1 / ratio), highlight: (n) => c2.highlight(n) };
      setGver((v) => v + 1);
      return () => { c2.kill(); sig.current = null; };
    }
    let hover = null, nb = new Set(), pinned = false;
    let r;
    try { r = new Sigma(g, box.current, {
      hideEdgesOnMove: true, labelRenderedSizeThreshold: level === 'package' ? 7 : 9, labelColor: { color: ink }, labelFont: 'Inter, system-ui, sans-serif', labelSize: 12, zIndex: true,
      defaultDrawNodeHover: (ctx, d, s) => {
        const t = d.full || d.label; ctx.font = `600 13px ${s.labelFont}`; const w = ctx.measureText(t).width;
        ctx.fillStyle = dark ? '#1c2a31' : '#ffffff'; ctx.strokeStyle = dark ? '#3b4f59' : '#c9d6dc';
        ctx.beginPath(); ctx.rect(d.x + d.size + 4, d.y - 12, w + 14, 24); ctx.fill(); ctx.stroke();
        ctx.fillStyle = ink; ctx.fillText(t, d.x + d.size + 11, d.y + 5);
      },
      nodeReducer: (n, a) => (hover && n !== hover && !nb.has(n) ? { ...a, color: dark ? '#2b383f' : '#dde4e8', label: '', zIndex: 0 } : n === hover ? { ...a, highlighted: true, zIndex: 2 } : { ...a, zIndex: 1 }),
      edgeReducer: (e, a) => {
        if (!hover) return a;
        const [s, t] = g.extremities(e);
        return s === hover || t === hover ? { ...a, color: dark ? 'rgba(240,240,240,0.55)' : 'rgba(18,18,18,0.45)', size: Math.max(1, a.size), zIndex: 1 } : { ...a, hidden: true };
      },
    }); } catch (e) { setFail(String(e && e.message || e)); return; }
    const setHover = (n) => { hover = n; nb = n == null ? new Set() : new Set(g.neighbors(n)); r.refresh({ skipIndexation: true }); };
    const isTouch = (ev) => { const o = ev && ev.original; return !!o && ((o.type || '').startsWith('touch') || o.pointerType === 'touch'); };
    const nearest = (x, y, max) => {
      let best = null, bd = max * max;
      g.forEachNode((n) => { const d = r.getNodeDisplayData(n); if (!d) return; const v = r.framedGraphToViewport(d); const dd = (v.x - x) ** 2 + (v.y - y) ** 2; if (dd < bd) { bd = dd; best = n; } });
      return best;
    };
    r.on('enterNode', ({ node }) => { if (!pinned) setHover(node); });
    r.on('leaveNode', () => { if (!pinned) setHover(null); });
    r.on('clickNode', ({ node, event }) => (isTouch(event) ? tap(node) : click(node)));
    r.on('clickStage', ({ event }) => { if (isTouch(event)) tap(nearest(event.x, event.y, 22)); else if (pinned) tap(null); });
    sig.current = {
      g,
      highlight: (n) => { pinned = n != null; setHover(n); },
      focus: (n, ratio) => { pinned = true; setHover(n); const p = r.getNodeDisplayData(n); if (p) r.getCamera().animate({ x: p.x, y: p.y, ratio }, { duration: 500 }); },
    };
    setGver((v) => v + 1);
    return () => { r.kill(); sig.current = null; };
  }, [level, M, dark, colorOf, onClass]);

  const matches = useMemo(() => {
    if (!find || !sig.current) return [];
    const f = find.toLowerCase(); const out = [];
    sig.current.g.forEachNode((n, a) => { if (out.length < 12 && a.full.toLowerCase().includes(f)) out.push([n, a.full]); });
    return out;
  }, [find, level, gver]);
  const focus = (n) => { if (!sig.current) return; setSel({ node: n, full: sig.current.g.getNodeAttribute(n, 'full') }); sig.current.focus(n, level === 'package' ? 0.3 : 0.15); };

  return (
    <div className="macro">
      <div className="bar">
        <div className="seg" role="group" aria-label="Level">
          <button className={level === 'package' ? 'on' : ''} onClick={() => setLevel('package')}>Package ({M.packages.length})</button>
          <button className={level === 'class' ? 'on' : ''} onClick={() => setLevel('class')}>Class ({M.classes.length.toLocaleString('en-US')})</button>
        </div>
        <input value={find} onChange={(e) => setFind(e.target.value)} placeholder={level === 'package' ? 'Find a package, e.g. engine.internal' : 'Find a class, e.g. SessionImpl'} aria-label="Find a node" />
      </div>
      {matches.length > 0 && <div className="chips">{matches.map(([n, f]) => <button key={n} onClick={() => focus(n)}>{f.replace(/^org\.hibernate\./, '')}</button>)}</div>}
      {fail && <div className="err" role="alert"><b>The overview graph could not be shown.</b> {fail}</div>}
      {!WEBGL && <p className="muted">This browser has no WebGL, so the overview is drawn with Canvas 2D. It works the same but is slower.</p>}
      <div className="sig" ref={box} />
      {sel && (
        <div className="selbar">
          <span title={sel.full}>{sel.full.replace(/^org\.hibernate\./, '')}</span>
          <button className="go" onClick={() => open(sel.full)}>{level === 'package' ? 'Show its classes' : 'Open call chain'}</button>
          <button className="x" aria-label="Clear selection" onClick={() => { setSel(null); if (sig.current) sig.current.highlight(null); }}>×</button>
        </div>
      )}
      <div className="legend">{areas.map(([a, c]) => <span key={a}><i style={{ background: c }} />{a.replace(/^org\.hibernate\.?/, '') || '(root)'}</span>)}<span><i style={{ background: GREY }} />Other</span></div>
      <p className="muted">Hover or tap a node to see its links. Drag to pan; pinch or scroll to zoom. {level === 'package' ? 'Click a package, or tap it twice, to open its classes.' : 'Click a class, or tap it twice, to list its methods in the call chain view.'}</p>
    </div>
  );
}

class Guard extends React.Component {
  constructor(p) { super(p); this.state = { err: null }; }
  static getDerivedStateFromError(err) { return { err }; }
  componentDidUpdate(prev) { if (prev.view !== this.props.view && this.state.err) this.setState({ err: null }); }
  render() {
    if (!this.state.err) return this.props.children;
    return <div className="err" role="alert"><b>This view could not be shown.</b> {String(this.state.err && this.state.err.message || this.state.err)}</div>;
  }
}

function App({ M, D }) {
  const dark = useDark();
  const [view, setView] = useState(location.hash === '#micro' ? 'micro' : 'macro');
  const [pick, setPick] = useState(() => {
    const i = D.search.findIndex((s) => s === 'org.hibernate.internal.sessionimpl#firemerge()');
    return { q: 'SessionImpl fireMerge', root: i >= 0 ? i : null };
  });
  useEffect(() => { const f = () => setView(location.hash === '#micro' ? 'micro' : 'macro'); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  const go = (v) => { location.hash = v; setView(v); };
  const onClass = useCallback((full) => { setPick({ q: full + '#', root: null }); go('micro'); }, []);
  return (
    <>
      <nav className="tabs">
        <a href="#macro" className={view === 'macro' ? 'on' : ''} onClick={(e) => { e.preventDefault(); go('macro'); }}>Overview<span className="tsub">: packages and classes</span></a>
        <a href="#micro" className={view === 'micro' ? 'on' : ''} onClick={(e) => { e.preventDefault(); go('micro'); }}>Call chain<span className="tsub">: N-hop from a method</span></a>
      </nav>
      <Guard view={view}>{view === 'macro' ? <Macro M={M} onClass={onClass} dark={dark} /> : <ReactFlowProvider><Micro D={D} pick={pick} dark={dark} /></ReactFlowProvider>}</Guard>
    </>
  );
}

(async () => {
  const st = $('#status');
  try {
    let a = 0, b = 0;
    const show = () => { st.textContent = `Loading graph data ${((a + b) / 1048576).toFixed(1)} MB…`; };
    const [M, raw] = await Promise.all([load('data/macro.json', (n) => { a = n; show(); }), load('data/micro.json', (n) => { b = n; show(); })]);
    const D = prepMicro(raw);
    st.remove();
    createRoot($('#app')).render(<App M={M} D={D} />);
  } catch (e) { st.textContent = 'Could not load graph data: ' + e.message; }
})();
