// Canvas 2D fallback for the macro view when WebGL is not available.
// Same data as the Sigma view: node x/y/size/color/label/full from a graphology graph.
export function hasWebGL() {
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch (e) { return false; }
}

export class Canvas2D {
  constructor(g, el, { dark, onClick, labelMin = 7 }) {
    this.g = g; this.el = el; this.dark = dark; this.onClick = onClick; this.labelMin = labelMin;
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
    let drag = null;
    this.onWheel = (ev) => { ev.preventDefault(); const f = Math.exp(-ev.deltaY * 0.0015); this.zoomAt(ev.offsetX, ev.offsetY, f); };
    this.onDown = (ev) => { drag = { x: ev.clientX, y: ev.clientY, cx: this.cam.x, cy: this.cam.y, moved: false }; c.setPointerCapture(ev.pointerId); c.style.cursor = 'grabbing'; };
    this.onMove = (ev) => {
      if (drag) {
        const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
        this.cam.x = drag.cx - dx / this.cam.k; this.cam.y = drag.cy - dy / this.cam.k; this.draw(); return;
      }
      const h = this.pick(ev.offsetX, ev.offsetY);
      if (h !== this.hover) { this.hover = h; this.nb = h < 0 ? null : new Set(this.g.neighbors(this.ids[h]).map((x) => this.idx.get(x))); c.style.cursor = h < 0 ? 'grab' : 'pointer'; this.draw(); }
    };
    this.onUp = (ev) => {
      const d = drag; drag = null; c.style.cursor = this.hover < 0 ? 'grab' : 'pointer';
      if (d && !d.moved) { const h = this.pick(ev.offsetX, ev.offsetY); if (h >= 0) this.onClick(this.ids[h]); }
    };
    this.onLeave = () => { if (!drag && this.hover >= 0) { this.hover = -1; this.nb = null; this.draw(); } };
    c.addEventListener('wheel', this.onWheel, { passive: false });
    c.addEventListener('pointerdown', this.onDown); c.addEventListener('pointermove', this.onMove);
    c.addEventListener('pointerup', this.onUp); c.addEventListener('pointerleave', this.onLeave);
  }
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
  focus(id, zoom) { const i = this.idx.get(id); if (i == null) return; this.cam = { x: this.xs[i], y: this.ys[i], k: this.k0 * zoom }; this.hover = i; this.nb = new Set(this.g.neighbors(id).map((x) => this.idx.get(x))); this.draw(); }
  sx(i) { return (this.xs[i] - this.cam.x) * this.cam.k + this.w / 2; }
  sy(i) { return (this.ys[i] - this.cam.y) * this.cam.k + this.h / 2; }
  r(i) { return Math.max(1.2, this.sz[i] * Math.sqrt(this.cam.k / this.k0)); }
  pick(mx, my) {
    let best = -1, bd = Infinity;
    for (let i = 0; i < this.xs.length; i++) { const dx = this.sx(i) - mx, dy = this.sy(i) - my, d = dx * dx + dy * dy, rr = this.r(i) + 4; if (d < rr * rr && d < bd) { bd = d; best = i; } }
    return best;
  }
  draw() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.paint(); });
  }
  paint() {
    const { ctx, edges, dark } = this, hv = this.hover, nb = this.nb;
    const ink = dark ? '#e8edf0' : '#121212', dim = dark ? '#2b383f' : '#dde4e8';
    ctx.clearRect(0, 0, this.w, this.h);
    ctx.lineWidth = hv >= 0 ? 1 : 0.6;
    ctx.strokeStyle = hv >= 0 ? (dark ? 'rgba(240,240,240,0.55)' : 'rgba(18,18,18,0.45)') : (dark ? 'rgba(200,215,225,0.08)' : 'rgba(30,50,60,0.07)');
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
      ctx.fillStyle = hv >= 0 && i !== hv && !nb.has(i) ? dim : this.col[i];
      ctx.beginPath(); ctx.arc(x, y, r, 0, 6.2832); ctx.fill();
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
      const t = this.full[hv], x = this.sx(hv) + this.r(hv) + 4, y = this.sy(hv);
      ctx.font = '600 13px Inter, system-ui, sans-serif'; const w = ctx.measureText(t).width;
      ctx.fillStyle = dark ? '#1c2a31' : '#ffffff'; ctx.strokeStyle = dark ? '#3b4f59' : '#c9d6dc'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.rect(x, y - 12, w + 14, 24); ctx.fill(); ctx.stroke();
      ctx.fillStyle = ink; ctx.fillText(t, x + 7, y);
    }
  }
  kill() {
    cancelAnimationFrame(this.raf); this.ro.disconnect();
    const c = this.c; c.removeEventListener('wheel', this.onWheel); c.removeEventListener('pointerdown', this.onDown);
    c.removeEventListener('pointermove', this.onMove); c.removeEventListener('pointerup', this.onUp); c.removeEventListener('pointerleave', this.onLeave);
    c.remove();
  }
}
