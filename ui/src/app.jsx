import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { createRoot } from 'react-dom/client';
import { ReactFlow, ReactFlowProvider, Background, Controls, MiniMap, Handle, Position, MarkerType, useReactFlow } from '@xyflow/react';
import { CodeExplorer, useMedia } from './code.jsx';
import { prepIndex, getJSON } from './codedata.js';
import '@xyflow/react/dist/style.css';
import ELK from 'elkjs/lib/elk.bundled.js';
import Graph from 'graphology';

const $ = (s) => document.querySelector(s);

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
import { Canvas2D } from './canvas2d.js';

const elk = new ELK();
const KIND_LETTER = { Class: 'C', Interface: 'I', Enum: 'E', Annotation: '@' };
const KIND_CLASS = { Class: 'b-type', Interface: 'b-type b-iface', Enum: 'b-type b-enum', Annotation: 'b-type b-anno' };
async function layout(D, g, root, onSrc) {
  const children = [...g.nodes.keys()].map((id) => {
    const l = D.label(id), i = l.indexOf('#');
    const w = Math.max(150, Math.min(320, 50 + 7.6 * Math.max(l.length - i - 1, (i * 6.6) / 7.6)));
    return { id: String(id), width: Math.round(w), height: 44 };
  });
  const edges = [...g.edges.values()].map((e, i) => ({ id: 'e' + i, sources: [String(e.s)], targets: [String(e.t)] }));
  const res = await elk.layout({ id: 'g', layoutOptions: { 'elk.algorithm': 'layered', 'elk.direction': 'RIGHT', 'elk.layered.spacing.nodeNodeBetweenLayers': '90', 'elk.spacing.nodeNode': '14', 'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF', 'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP' }, children, edges });
  return res.children.map((c) => {
    const id = +c.id, t = D.types[D.typeOf(id)];
    return { id: c.id, type: 'm', position: { x: c.x, y: c.y }, data: { id, root: id === root, label: D.label(id), full: D.full(id), kind: t ? t.kind : '', w: c.width, onSrc } };
  });
}

const SrcIcon = () => <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 4 1.8 8l3.7 4M10.5 4l3.7 4-3.7 4" /></svg>;
function MNode({ data }) {
  const i = data.label.indexOf('#');
  return (
    <div className={'mn' + (data.root ? ' root' : '') + (data.focus ? ' focus' : '')} style={{ width: data.w }} title={data.full}>
      <Handle type="target" position={Position.Left} />
      <span className="cls"><i className={'bdg ' + (KIND_CLASS[data.kind] || 'b-other')}>{KIND_LETTER[data.kind] || '?'}</i><span>{data.label.slice(0, i)}</span></span>
      <b>{data.label.slice(i + 1)}</b>
      <button className="src nodrag" title="Open source" aria-label={'Open source of ' + data.label} onClick={(e) => { e.stopPropagation(); data.onSrc(data.id); }}><SrcIcon /></button>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}
const nodeTypes = { m: MNode };

function Micro({ D, pick, openSrc, dark }) {
  // Marker colours must be real colours (they end up in SVG ids), so read them from the theme.
  const col = useMemo(() => { const cs = getComputedStyle(document.documentElement); const v = (n) => cs.getPropertyValue(n).trim(); return { line: v('--line2'), acc: v('--accf'), sub: v('--sub') }; }, [dark]);
  const wideFlow = useMedia('(min-width: 900px)');
  const rf = useReactFlow();
  const [q, setQ] = useState('');
  const [root, setRoot] = useState(null);
  const [dir, setDir] = useState('both');
  const [depth, setDepth] = useState(2);
  const [max] = useState(120);
  const [nodes, setNodes] = useState([]);
  const [edges, setEdges] = useState([]);
  const [info, setInfo] = useState('');
  const [hot, setHot] = useState(null);
  const [anim, setAnim] = useState(false);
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

  const render = useCallback(async (g, focus, animate, center) => {
    const ns = await layout(D, g, focus, openSrc);
    const es = [...g.edges.values()].map((e) => ({
      id: e.s + '>' + e.t, source: String(e.s), target: String(e.t), type: 'default',
      className: e.dyn ? 'dyn' : '', data: { dyn: e.dyn },
      markerEnd: { type: MarkerType.ArrowClosed, width: 12, height: 12, color: col.line },
    }));
    if (animate) { setAnim(true); setTimeout(() => setAnim(false), 420); }
    setNodes(ns); setEdges(es);
    // Fit the whole chain when it stays readable; otherwise centre the method of interest at a legible zoom.
    requestAnimationFrame(() => {
      const box = flowBox.current; if (!box || !ns.length) return;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const n of ns) { x0 = Math.min(x0, n.position.x); y0 = Math.min(y0, n.position.y); x1 = Math.max(x1, n.position.x + n.data.w); y1 = Math.max(y1, n.position.y + 44); }
      const fit = Math.min(box.clientWidth / ((x1 - x0) * 1.12), box.clientHeight / ((y1 - y0) * 1.12));
      const c = ns.find((n) => n.id === String(center ?? focus));
      if (fit >= 0.62 || !c) rf.fitView({ padding: 0.12, duration: 350, maxZoom: 1.1 });
      else {
        // Keep the method in view but never scroll past the edge of the chain, so no empty band shows.
        const z = 0.8, pad = 24 / z, hw = box.clientWidth / 2 / z, hh = box.clientHeight / 2 / z;
        const cx = (lo, hi, v, h) => (hi - lo + 2 * pad <= 2 * h ? (lo + hi) / 2 : Math.min(Math.max(v, lo - pad + h), hi + pad - h));
        rf.setCenter(cx(x0, x1, c.position.x + c.data.w / 2, hw), cx(y0, y1, c.position.y + 22, hh), { zoom: z, duration: 350 });
      }
    });
  }, [D, rf, openSrc, col]);

  useEffect(() => {
    if (root == null) return;
    const g = { nodes: new Map(), edges: new Map() };
    let tr = false;
    if (dir !== 'in') tr = walk(D, root, 'out', depth, max, g) || tr;
    if (dir !== 'out') tr = walk(D, root, 'in', depth, max, g) || tr;
    gRef.current = g; setHot(null);
    setInfo(`${g.nodes.size} methods, ${g.edges.size} calls` + (tr ? `, capped at ${max} methods` : ''));
    render(g, root, false);
  }, [root, dir, depth, max, D, render]);

  const expand = useCallback((id) => {
    const g = gRef.current; if (!g) return;
    const before = g.nodes.size;
    walk(D, id, 'out', 1, g.nodes.size + 40, g);
    walk(D, id, 'in', 1, g.nodes.size + 40, g);
    setInfo(`${g.nodes.size} methods, ${g.edges.size} calls. Expanded ${D.label(id)}: ${g.nodes.size - before} added`);
    setHot(String(id));
    render(g, root, true, id);
  }, [D, render, root]);

  // Focus: the hovered (or last expanded) node, its direct callers and callees stay bright, the rest dims.
  const view = useMemo(() => {
    if (!hot) return { nodes, edges };
    const near = new Set([hot]);
    for (const e of edges) { if (e.source === hot) near.add(e.target); if (e.target === hot) near.add(e.source); }
    return {
      nodes: nodes.map((n) => ({ ...n, className: near.has(n.id) ? '' : 'dim', data: n.id === hot ? { ...n.data, focus: true } : n.data })),
      edges: edges.map((e) => {
        const out = e.source === hot, inn = e.target === hot;
        const cls = (e.className || '') + (out ? ' hi' : inn ? ' hi inn' : ' dim');
        return { ...e, className: cls, zIndex: out || inn ? 1 : 0, markerEnd: { ...e.markerEnd, color: out ? col.acc : inn ? col.sub : col.line } };
      }),
    };
  }, [hot, nodes, edges, col]);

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
            <option value="both">Callers and callees</option>
            <option value="in">Callers only</option>
            <option value="out">Callees only</option>
          </select>
          <label htmlFor="depth">Depth</label>
          <select id="depth" value={depth} onChange={(e) => setDepth(+e.target.value)}>
            {[1, 2, 3].map((d) => <option key={d} value={d}>{d} {d === 1 ? 'hop' : 'hops'}</option>)}
          </select>
        </div>
        <p className="muted">{root == null ? 'Pick a method to start.' : info}</p>
        {root != null && <button className="ghost" onClick={() => openSrc(root)}>Open {D.label(root)} in the code explorer</button>}
        <p className="muted">Callers sit to the left and callees to the right. Click or tap a method to add its own callers and callees. Dashed lines are calls that reach an override through an interface or superclass.</p>
      </aside>
      <div className={'flow' + (anim ? ' anim' : '')} ref={flowBox}>
        <ReactFlow nodes={view.nodes} edges={view.edges} nodeTypes={nodeTypes} colorMode={dark ? 'dark' : 'light'}
          onNodeClick={(_, n) => expand(n.data.id)} onNodeMouseEnter={(_, n) => setHot(n.id)} onNodeMouseLeave={() => setHot(null)} onPaneClick={() => setHot(null)}
          nodesDraggable={true} minZoom={0.1} proOptions={{ hideAttribution: false }}>
          <Background gap={24} size={1} />
          <Controls showInteractive={false} />
          {wideFlow && <MiniMap pannable zoomable nodeStrokeWidth={0} nodeBorderRadius={3} nodeColor={(n) => (n.data.root ? col.acc : col.line)} maskColor={dark ? 'rgba(21,22,24,.72)' : 'rgba(243,244,245,.72)'} />}
        </ReactFlow>
        <div className="gkey">
          <span><svg viewBox="0 0 26 8"><path d="M1 4h20" /><path d="M20 1l5 3-5 3z" className="f" /></svg>direct call</span>
          <span><svg viewBox="0 0 26 8"><path d="M1 4h20" strokeDasharray="4 3" /><path d="M20 1l5 3-5 3z" className="f" /></svg>through an override</span>
        </div>
      </div>
    </div>
  );
}

// ---------- macro: precomputed ForceAtlas2 positions drawn on a canvas ----------
const PALETTE = ['#5b8db8', '#4e9c93', '#8b78b3', '#b66e63', '#7d9b55', '#a47398', '#c0974a', '#6f8596'];
const greyFor = (dark) => (dark ? '#737a84' : '#b5bac1');
const SHAPE = { C: 'circle', I: 'ring', E: 'diamond', A: 'triangle', '-': 'circle' };
const ShapeIcon = ({ s }) => (
  <svg viewBox="-6 -6 12 12" aria-hidden="true">
    {s === 'circle' && <circle r="4.5" className="f" />}
    {s === 'ring' && <circle r="4" className="s" />}
    {s === 'diamond' && <path d="M0-5.5 5.5 0 0 5.5-5.5 0z" className="f" />}
    {s === 'triangle' && <path d="M0-5.5 5.2 3.6h-10.4z" className="f" />}
  </svg>
);

function Macro({ M, onClass, onSrcClass, dark }) {
  const box = useRef(null);
  const [level, setLevel] = useState('package');
  const [find, setFind] = useState('');
  const sig = useRef(null);
  const [sel, setSel] = useState(null);
  const [gver, setGver] = useState(0);
  const selRef = useRef(null);
  selRef.current = sel;
  const open = useCallback((full) => {
    setSel(null);
    if (level === 'package') { setLevel('class'); setFind(full + '.'); } else onSrcClass(full);
  }, [level, onSrcClass]);
  const openRef = useRef(open);
  openRef.current = open;
  const areas = useMemo(() => {
    const cnt = new Map();
    M.packages.forEach(([, size, area]) => cnt.set(area, (cnt.get(area) || 0) + size));
    return [...cnt.entries()].sort((a, b) => b[1] - a[1]).slice(0, PALETTE.length).map(([a], i) => [a, PALETTE[i]]);
  }, [M]);
  const GREY = greyFor(dark);
  const colorOf = useMemo(() => { const m = new Map(areas); return (a) => m.get(a) || GREY; }, [areas, GREY]);

  useEffect(() => {
    const g = new Graph({ type: 'directed' });
    // Node sizes are in screen pixels, so shrink them on narrow screens to keep the layout readable.
    const k = Math.min(1, Math.max(0.5, (box.current.clientWidth || 1000) / 1000));
    if (level === 'package') {
      M.packages.forEach(([name, size, area], i) => g.addNode('p' + i, { x: M.packagePos[i][0], y: M.packagePos[i][1], size: (2 + Math.sqrt(size) * 1.5) * k, color: colorOf(area), shape: 'circle', label: name.replace(/^org\.hibernate\./, ''), full: name }));
      M.packageEdges.forEach(([a, b]) => { if (a !== b) g.mergeEdge('p' + a, 'p' + b); });
    } else {
      const kinds = M.classKinds || '';
      M.classes.forEach(([name, p, size], i) => g.addNode('c' + i, { x: M.classPos[i][0], y: M.classPos[i][1], size: (1.6 + Math.sqrt(size) * 0.7) * k, color: colorOf(M.packages[p][2]), shape: SHAPE[kinds[i]] || 'circle', label: name.slice(name.lastIndexOf('.') + 1), full: name }));
      M.classEdges.forEach(([a, b]) => { if (a !== b) g.mergeEdge('c' + a, 'c' + b); });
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
    const c2 = new Canvas2D(g, box.current, { onClick: click, onTap: tap, labelMin: level === 'package' ? 6 : 8 });
    sig.current = { g, c2, focus: (n, z) => c2.focus(n, z), highlight: (n) => c2.highlight(n) };
    setGver((v) => v + 1);
    return () => { c2.kill(); sig.current = null; };
  }, [level, M, dark, colorOf]);

  const matches = useMemo(() => {
    if (!find || !sig.current) return [];
    const f = find.toLowerCase(); const out = [];
    sig.current.g.forEachNode((n, a) => { if (out.length < 12 && a.full.toLowerCase().includes(f)) out.push([n, a.full]); });
    return out;
  }, [find, level, gver]);
  const focus = (n) => { if (!sig.current) return; setSel({ node: n, full: sig.current.g.getNodeAttribute(n, 'full') }); sig.current.focus(n, level === 'package' ? 2.2 : 6); };
  const c2 = () => sig.current && sig.current.c2;
  const g = sig.current && sig.current.g;

  return (
    <div className="macro">
      <div className="bar">
        <div className="seg" role="group" aria-label="Level">
          <button className={level === 'package' ? 'on' : ''} onClick={() => setLevel('package')}>Packages {M.packages.length}</button>
          <button className={level === 'class' ? 'on' : ''} onClick={() => setLevel('class')}>Classes {M.classes.length.toLocaleString('en-US')}</button>
        </div>
        <input value={find} onChange={(e) => setFind(e.target.value)} placeholder={level === 'package' ? 'Find a package, e.g. engine.internal' : 'Find a class, e.g. SessionImpl'} aria-label="Find a node" />
      </div>
      {matches.length > 0 && <div className="chips">{matches.map(([n, f]) => <button key={n} onClick={() => focus(n)}>{f.replace(/^org\.hibernate\./, '')}</button>)}</div>}
      <div className="gframe">
        <div className="sig" ref={box} />
        <div className="zoom">
          <button aria-label="Zoom in" onClick={() => c2() && c2().zoomBy(1.6)}>+</button>
          <button aria-label="Zoom out" onClick={() => c2() && c2().zoomBy(1 / 1.6)}>−</button>
          <button aria-label="Show the whole graph" onClick={() => c2() && c2().reset()}><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" /></svg></button>
        </div>
        {g && <div className="gstat">{g.order.toLocaleString('en-US')} {level === 'package' ? 'packages' : 'classes'}, {g.size.toLocaleString('en-US')} dependencies</div>}
      </div>
      {sel && (
        <div className="selbar">
          <span title={sel.full}>{sel.full.replace(/^org\.hibernate\./, '')}</span>
          {level === 'class' && <button onClick={() => onClass(sel.full)}>Call chain</button>}
          <button className="go" onClick={() => open(sel.full)}>{level === 'package' ? 'Show its classes' : 'Open source'}</button>
          <button className="x" aria-label="Clear selection" onClick={() => { setSel(null); if (sig.current) sig.current.highlight(null); }}>×</button>
        </div>
      )}
      <div className="legend">
        {areas.map(([a, c]) => <span key={a}><i style={{ background: c }} />{a.replace(/^org\.hibernate\.?/, '') || '(root)'}</span>)}<span><i style={{ background: GREY }} />other</span>
        {level === 'class' && <><span className="sep" /><span className="sh"><ShapeIcon s="circle" />class</span><span className="sh"><ShapeIcon s="ring" />interface</span><span className="sh"><ShapeIcon s="diamond" />enum</span><span className="sh"><ShapeIcon s="triangle" />annotation</span></>}
      </div>
      <p className="muted">Size shows {level === 'package' ? 'the number of classes' : 'lines of code'}, colour shows the area of the code base. Hover or tap a node to see what it depends on (amber) and what depends on it (grey). {level === 'package' ? 'Click a package, or tap it twice, to open its classes.' : 'Click a class, or tap it twice, to open its source.'}</p>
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

// ---------- routing ----------
// #code/F:L~S  (file, 0-based line, selected symbol)   #code/~S   #code/t=org.hibernate.Session
// #macro   #micro   #micro/123 (method index)   #micro/q=text
function parseHash(h = location.hash) {
  const nonce = Date.now() + Math.random();
  if (h.startsWith('#macro')) return { view: 'macro', nonce };
  if (h.startsWith('#micro')) {
    const rest = h.slice(7);
    if (rest.startsWith('q=')) return { view: 'micro', q: decodeURIComponent(rest.slice(2)), nonce };
    return { view: 'micro', mi: rest && /^\d+$/.test(rest) ? +rest : null, nonce };
  }
  const rest = h.startsWith('#code/') ? h.slice(6) : '';
  if (rest.startsWith('t=')) return { view: 'code', fqn: decodeURIComponent(rest.slice(2)), nonce };
  const m = rest.match(/^(?:(\d+):(\d+))?(?:~(\d+))?$/);
  if (!m) return { view: 'code', nonce };
  return { view: 'code', file: m[1] != null ? +m[1] : null, line: m[2] != null ? +m[2] : 0, sym: m[3] != null ? +m[3] : null, nonce };
}
const codeHash = (r) => '#code/' + (r.file != null ? r.file + ':' + (r.line || 0) : '') + (r.sym != null ? '~' + r.sym : '');

function findType(X, fqn) {
  const dot = fqn.lastIndexOf('.');
  const pkg = fqn.slice(0, dot), nm = fqn.slice(dot + 1).replace(/\$.*/, '');
  for (let i = 0; i < X.internal; i++) if (X.S.n[i] === nm && X.cat(i) === 'type' && X.S.o[i] < 0 && X.S.pkgs[X.S.p[i]] === pkg) return i;
  return -1;
}

function Loading({ what, bytes }) {
  return <div className="loadbox"><div className="spin" /><p>Loading {what}{bytes ? ` · ${(bytes / 1048576).toFixed(1)} MB` : ''}</p></div>;
}

const TABS = [
  ['code', 'Code explorer', 'search, definitions, references'],
  ['macro', 'Overview', 'packages and classes'],
  ['micro', 'Call chain', 'N-hop from a method'],
];

function App() {
  const dark = useDark();
  const [route, setRoute] = useState(() => parseHash());
  const [X, setX] = useState(null);
  const [M, setM] = useState(null);
  const [D, setD] = useState(null);
  const [bytes, setBytes] = useState({});
  const [err, setErr] = useState(null);
  const started = useRef({});
  useEffect(() => { const f = () => setRoute(parseHash()); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  const need = (k, fn) => {
    if (started.current[k]) return;
    started.current[k] = true;
    fn().catch((e) => { started.current[k] = false; setErr(String(e && e.message || e)); });
  };
  const view = route.view;
  const lastCode = useRef('#code');
  if (view === 'code' && route.file != null) lastCode.current = location.hash || '#code';
  useEffect(() => {
    if (view === 'code') need('x', () => load('data/code/symbols.json', (n) => setBytes((b) => ({ ...b, x: n }))).then((S) => setX(prepIndex(S))));
    if (view === 'macro') need('m', () => load('data/macro.json', (n) => setBytes((b) => ({ ...b, m: n }))).then(setM));
    if (view === 'micro') need('d', () => load('data/micro.json', (n) => setBytes((b) => ({ ...b, d: n }))).then((raw) => setD(prepMicro(raw))));
  }, [view]);

  // Resolve code routes that name a symbol or type but no file.
  useEffect(() => {
    if (view !== 'code' || !X || route.file != null) return;
    let s = route.sym;
    if (route.fqn) s = findType(X, route.fqn);
    if (s == null || s < 0) s = findType(X, 'org.hibernate.Session');
    if (s >= 0 && X.S.f[s] >= 0) history.replaceState(null, '', codeHash({ file: X.S.f[s], line: X.S.l[s], sym: s }));
    else history.replaceState(null, '', codeHash({ file: X.S.f[findType(X, 'org.hibernate.Session')], line: 0, sym: s }));
    setRoute(parseHash());
  }, [view, X, route]);

  const nav = useCallback((r, replace) => {
    const h = codeHash(r);
    if (replace) { history.replaceState(null, '', h); setRoute((p) => ({ ...parseHash(h), nonce: p.nonce, local: r.local })); return; }
    if (location.hash === h) setRoute({ ...parseHash(h), local: r.local });
    else { location.hash = h; if (r.local != null) setTimeout(() => setRoute((p) => ({ ...p, local: r.local })), 0); }
  }, []);
  const openCallChain = useCallback((mi) => { location.hash = '#micro/' + mi; }, []);
  const openSrc = useCallback((mi) => { getJSON('micro2sym.json').then((a) => { location.hash = '#code/~' + a[mi]; }); }, []);
  const onClass = useCallback((full) => { location.hash = '#micro/q=' + encodeURIComponent(full + '#'); }, []);
  const onSrcClass = useCallback((full) => { location.hash = '#code/t=' + encodeURIComponent(full); }, []);

  const pick = useMemo(() => {
    if (!D || view !== 'micro') return null;
    if (route.mi != null && route.mi < D.n) return { q: D.label(route.mi), root: route.mi };
    if (route.q) return { q: route.q, root: null };
    const i = D.search.findIndex((s) => s === 'org.hibernate.internal.sessionimpl#firemerge()');
    return { q: 'SessionImpl fireMerge', root: i >= 0 ? i : null };
  }, [D, view, route.mi, route.q]);

  let body;
  if (err) body = <div className="err" role="alert"><b>Could not load data.</b> {err}</div>;
  else if (view === 'code') body = X && route.file != null ? <CodeExplorer X={X} route={route} nav={nav} openCallChain={openCallChain} /> : <Loading what="the symbol index" bytes={bytes.x} />;
  else if (view === 'macro') body = M ? <Macro M={M} onClass={onClass} onSrcClass={onSrcClass} dark={dark} /> : <Loading what="the dependency graph" bytes={bytes.m} />;
  else body = D && pick ? <ReactFlowProvider><Micro D={D} pick={pick} openSrc={openSrc} dark={dark} /></ReactFlowProvider> : <Loading what="the call graph" bytes={bytes.d} />;
  return (
    <>
      <nav className="tabs" role="tablist">
        {TABS.map(([k, l, sub]) => (
          <a key={k} href={k === 'code' && view !== 'code' ? lastCode.current : '#' + k} role="tab" aria-selected={view === k} className={view === k ? 'on' : ''}>{l}<span className="tsub">{sub}</span></a>
        ))}
      </nav>
      <Guard view={view}><div className="view" key={view}>{body}</div></Guard>
    </>
  );
}

createRoot($('#app')).render(<App />);
