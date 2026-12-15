// Canvas 2D fallback for the macro view when WebGL is not available.
// Same data as the Sigma view: node x/y/size/color/label/full from a graphology graph.
export function hasWebGL() {
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch (e) { return false; }
}

export class Canvas2D {
  constructor(g, el, { dark, onClick, onTap, labelMin = 7 }) {
    this.g = g; this.el = el; this.dark = dark; this.onClick = onClick; this.onTap = onTap || (() => {}); this.labelMin = labelMin;
    const ids = g.nodes(); this.ids = ids; const n = ids.length;
    this.idx = new Map(ids.map((id, i) => [id, i]));
    this.xs = new Float64Array(n); this.ys = new Float64Array(n); this.sz = new Float64Array(n);
    this.col = []; this.lab = []; this.full = [];
    ids.forEach((id, i) => { const a = g.getNodeAttributes(id); this.xs[i] = a.x; this.ys[i] = -a.y; this.sz[i] = a.size; this.col[i] = a.color; this.lab[i] = a.label; this.full[i] = a.full; });
    const e = []; g.forEachEdge((k, a, s, t) => { e.push(this.idx.get(s), this.idx.get(t)); }); this.edges = Int32Array.from(e);
    this.bySize = [...ids.keys()].sort((a, b) => this.sz[b] - this.sz[a]);
    this.hover = -1; this.nb = null;
    const c = document.createElement('canvas'); c.style.width = '100%'; c.style.height = '100%'; c.style.display = 'block'; c.style.cursor = 'grab';
    c.setAttribute('role', 'img'); c.setAttribute('aria-label', 'Dependency graph');
    el.appendChild(c); this.c = c; this.ctx = c.getContext('2d');
    this.fit();
    this.ro = new ResizeObserver(() => { this.fit(true); }); this.ro.observe(el);
    // Mouse: drag pans, wheel zooms, hover highlights, click opens.
    // Touch/pen: one finger pans, two fingers pinch-zoom, a tap selects (onTap).
    let drag = null, pinch = null;
    const pts = new Map();
    const pos = (ev) => { const b = c.getBoundingClientRect(); return { x: ev.clientX - b.left, y: ev.clientY - b.top }; };
    c.style.touchAction = 'none';
    this.onWheel = (ev) => { ev.preventDefault(); const f = Math.exp(-ev.deltaY * 0.0015); this.zoomAt(ev.offsetX, ev.offsetY, f); };
    this.onDown = (ev) => {
      const p = pos(ev); pts.set(ev.pointerId, p);
      try { c.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
      if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
        if (drag) drag.moved = true;
        return;
      }
      if (pts.size === 1) { drag = { x: p.x, y: p.y, cx: this.cam.x, cy: this.cam.y, moved: false, touch: ev.pointerType !== 'mouse' }; c.style.cursor = 'grabbing'; }
    };
    this.onMove = (ev) => {
      if (pts.has(ev.pointerId)) pts.set(ev.pointerId, pos(ev));
      if (pinch && pts.size >= 2) {
        const [a, b] = [...pts.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y) || 1, mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        this.cam.x -= (mx - pinch.mx) / this.cam.k; this.cam.y -= (my - pinch.my) / this.cam.k;
        this.zoomAt(mx, my, d / pinch.d);
        pinch = { d, mx, my }; return;
      }
      if (drag && pts.has(ev.pointerId)) {
        const p = pos(ev), dx = p.x - drag.x, dy = p.y - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > (drag.touch ? 8 : 4)) drag.moved = true;
        if (drag.moved) { this.cam.x = drag.cx - dx / this.cam.k; this.cam.y = drag.cy - dy / this.cam.k; this.draw(); }
        return;
      }
      if (ev.pointerType !== 'mouse') return;
      const h = this.pick(ev.offsetX, ev.offsetY, 0);
      if (h !== this.hover) { this.setHover(h); c.style.cursor = h < 0 ? 'grab' : 'pointer'; }
    };
    this.onUp = (ev) => {
      const p = pos(ev); pts.delete(ev.pointerId);
      if (pts.size === 1) { // one finger left after a pinch: keep panning from here
        const q = [...pts.values()][0]; pinch = null; drag = { x: q.x, y: q.y, cx: this.cam.x, cy: this.cam.y, moved: true, touch: true }; return;
      }
      if (pts.size > 0) return;
      const d = drag; drag = null; pinch = null; c.style.cursor = this.hover < 0 ? 'grab' : 'pointer';
      if (!d || d.moved) return;
      if (d.touch) { const h = this.pick(p.x, p.y, 14); this.onTap(h >= 0 ? this.ids[h] : null); return; }
      const h = this.pick(p.x, p.y, 0); if (h >= 0) this.onClick(this.ids[h]);
    };
    this.onCancel = (ev) => { pts.delete(ev.pointerId); if (!pts.size) { drag = null; pinch = null; } };
    this.onLeave = (ev) => { if (ev.pointerType === 'mouse' && !drag && this.hover >= 0 && !this.pinned) this.setHover(-1); };
    c.addEventListener('wheel', this.onWheel, { passive: false });
    c.addEventListener('pointerdown', this.onDown); c.addEventListener('pointermove', this.onMove);
    c.addEventListener('pointerup', this.onUp); c.addEventListener('pointercancel', this.onCancel); c.addEventListener('pointerleave', this.onLeave);
  }
  setHover(h) { this.hover = h; this.nb = h < 0 ? null : new Set(this.g.neighbors(this.ids[h]).map((x) => this.idx.get(x))); this.draw(); }
  highlight(id) { const i = id == null ? -1 : this.idx.get(id); this.pinned = i >= 0; this.setHover(i == null ? -1 : i); }
  fit(keep) {
    const w = this.el.clientWidth || 600, h = this.el.clientHeight || 400, dpr = window.devicePixelRatio || 1;
    this.w = w; this.h = h; this.c.width = w * dpr; this.c.height = h * dpr; this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!keep || !this.cam) {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (let i = 0; i < this.xs.length; i++) { x0 = Math.min(x0, this.xs[i]); x1 = Math.max(x1, this.xs[i]); y0 = Math.min(y0, this.ys[i]); y1 = Math.max(y1, this.ys[i]); }
      const k = 0.92 * Math.min(w / (x1 - x0 || 1), h / (y1 - y0 || 1));
      this.k0 = k; this.cam = { x: (x0 + x1) / 2, y: (y0 + y1) / 2, k };
    }
    this.draw();
  }
  zoomAt(sx, sy, f) {
    const k = Math.max(this.k0 * 0.5, Math.min(this.k0 * 80, this.cam.k * f));
    const wx = this.cam.x + (sx - this.w / 2) / this.cam.k, wy = this.cam.y + (sy - this.h / 2) / this.cam.k;
    this.cam.k = k; this.cam.x = wx - (sx - this.w / 2) / k; this.cam.y = wy - (sy - this.h / 2) / k; this.draw();
  }
  focus(id, zoom) { const i = this.idx.get(id); if (i == null) return; this.cam = { x: this.xs[i], y: this.ys[i], k: this.k0 * zoom }; this.pinned = true; this.setHover(i); }
  sx(i) { return (this.xs[i] - this.cam.x) * this.cam.k + this.w / 2; }
  sy(i) { return (this.ys[i] - this.cam.y) * this.cam.k + this.h / 2; }
  r(i) { return Math.max(1.2, this.sz[i] * Math.sqrt(this.cam.k / this.k0)); }
  pick(mx, my, extra = 0) {
    let best = -1, bd = Infinity;
    for (let i = 0; i < this.xs.length; i++) { const dx = this.sx(i) - mx, dy = this.sy(i) - my, d = dx * dx + dy * dy, rr = this.r(i) + 4 + extra; if (d < rr * rr && d < bd) { bd = d; best = i; } }
    return best;
  }
  draw() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.paint(); });
  }
  paint() {
    const { ctx, edges, dark } = this, hv = this.hover, nb = this.nb;
    const ink = dark ? '#e6e9f5' : '#141a2e', dim = dark ? '#1f2740' : '#e1e5f0';
    ctx.clearRect(0, 0, this.w, this.h);
    ctx.lineWidth = hv >= 0 ? 1 : 0.6;
    ctx.strokeStyle = hv >= 0 ? (dark ? 'rgba(170,160,255,0.6)' : 'rgba(90,70,220,0.45)') : (dark ? 'rgba(150,170,255,0.07)' : 'rgba(40,50,110,0.06)');
    ctx.beginPath();
    for (let j = 0; j < edges.length; j += 2) {
      const a = edges[j], b = edges[j + 1];
      if (hv >= 0 && a !== hv && b !== hv) continue;
      ctx.moveTo(this.sx(a), this.sy(a)); ctx.lineTo(this.sx(b), this.sy(b));
    }
    ctx.stroke();
    const order = this.bySize.slice().reverse();
    for (const i of order) {
      const x = this.sx(i), y = this.sy(i), r = this.r(i);
      if (x < -r || y < -r || x > this.w + r || y > this.h + r) continue;
      const off = hv >= 0 && i !== hv && !nb.has(i);
      ctx.fillStyle = off ? dim : this.col[i];
      ctx.globalAlpha = off ? 1 : 0.92;
      ctx.beginPath(); ctx.arc(x, y, r, 0, 6.2832); ctx.fill();
      ctx.globalAlpha = 1;
      if (!off && r > 3) { ctx.lineWidth = i === hv ? 2.5 : 1; ctx.strokeStyle = i === hv ? ink : dark ? 'rgba(255,255,255,0.18)' : 'rgba(255,255,255,0.7)'; ctx.stroke(); }
    }
    ctx.font = '12px Inter, system-ui, sans-serif'; ctx.fillStyle = ink; ctx.textBaseline = 'middle';
    const used = new Set();
    for (const i of this.bySize) {
      if (hv >= 0 && i !== hv && !nb.has(i)) continue;
      const r = this.r(i); if (r < this.labelMin && !(hv >= 0 && nb.has(i))) continue;
      const x = this.sx(i) + r + 3, y = this.sy(i);
      if (x < 0 || y < 0 || x > this.w || y > this.h) continue;
      const key = Math.floor(x / 110) + ':' + Math.floor(y / 16);
      if (used.has(key)) continue; used.add(key);
      ctx.fillText(this.lab[i], x, y);
    }
    if (hv >= 0) {
      const t = this.full[hv]; let y = this.sy(hv);
      ctx.font = '600 13px Inter, system-ui, sans-serif'; const w = ctx.measureText(t).width;
      let x = this.sx(hv) + this.r(hv) + 4;
      if (x + w + 14 > this.w - 4) x = Math.max(4, Math.min(this.sx(hv) - this.r(hv) - 4 - (w + 14), this.w - w - 18));
      y = Math.max(14, Math.min(this.h - 14, y));
      ctx.fillStyle = dark ? '#161d33' : '#ffffff'; ctx.strokeStyle = dark ? '#3a4470' : '#cdd3e6'; ctx.lineWidth = 1;
      ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(x, y - 13, w + 16, 26, 8); else ctx.rect(x, y - 13, w + 16, 26); ctx.fill(); ctx.stroke();
      ctx.fillStyle = ink; ctx.fillText(t, x + 8, y);
    }
  }
  kill() {
    cancelAnimationFrame(this.raf); this.ro.disconnect();
    const c = this.c; c.removeEventListener('wheel', this.onWheel); c.removeEventListener('pointerdown', this.onDown);
    c.removeEventListener('pointermove', this.onMove); c.removeEventListener('pointerup', this.onUp); c.removeEventListener('pointercancel', this.onCancel); c.removeEventListener('pointerleave', this.onLeave);
    c.remove();
  }
}
