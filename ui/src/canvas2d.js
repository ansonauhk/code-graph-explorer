// Canvas 2D renderer for the overview graph (packages or classes).
// Nodes: { x, y, size, color, shape, label, full } from a graphology graph. Edges are directed.
// Focus (hover or selection) keeps the node and its neighbours at full strength, dims the rest,
// and draws its edges as curves with arrowheads: outgoing in the accent colour, incoming in grey.
// Labels follow semantic zoom: larger nodes are labelled first, and a label is skipped when it would
// overlap one already drawn.
const ease = (t) => 1 - Math.pow(1 - t, 3);
const css = (el, name, fb) => (getComputedStyle(el).getPropertyValue(name) || fb).trim() || fb;

export class Canvas2D {
  constructor(g, el, { onClick, onTap, labelMin = 7 }) {
    this.g = g; this.el = el; this.onClick = onClick; this.onTap = onTap || (() => {}); this.labelMin = labelMin;
    this.theme = {
      ink: css(el, '--ink', '#1a1c1f'), sub: css(el, '--sub', '#4b525b'), muted: css(el, '--muted', '#767d87'),
      bg: css(el, '--panel', '#ffffff'), acc: css(el, '--accf', '#e09a2d'),
      font: '"IBM Plex Sans", system-ui, sans-serif',
    };
    const ids = g.nodes(); this.ids = ids; const n = ids.length;
    this.idx = new Map(ids.map((id, i) => [id, i]));
    this.xs = new Float64Array(n); this.ys = new Float64Array(n); this.sz = new Float64Array(n);
    this.col = []; this.lab = []; this.full = []; this.shape = [];
    ids.forEach((id, i) => {
      const a = g.getNodeAttributes(id);
      this.xs[i] = a.x; this.ys[i] = -a.y; this.sz[i] = a.size; this.col[i] = a.color; this.lab[i] = a.label; this.full[i] = a.full; this.shape[i] = a.shape || 'circle';
    });
    const e = []; g.forEachEdge((k, a, s, t) => { e.push(this.idx.get(s), this.idx.get(t)); }); this.edges = Int32Array.from(e);
    this.out = Array.from({ length: n }, () => []); this.inn = Array.from({ length: n }, () => []);
    for (let j = 0; j < this.edges.length; j += 2) { const a = this.edges[j], b = this.edges[j + 1]; if (a === b) continue; this.out[a].push(b); this.inn[b].push(a); }
    this.bySize = [...ids.keys()].sort((a, b) => this.sz[b] - this.sz[a]);
    this.focusI = -1; this.prevI = -1; this.nb = null; this.fadeT = 1; this.moving = false;
    const c = document.createElement('canvas'); c.style.width = '100%'; c.style.height = '100%'; c.style.display = 'block'; c.style.cursor = 'grab';
    c.setAttribute('role', 'img'); c.setAttribute('aria-label', 'Dependency graph');
    el.appendChild(c); this.c = c; this.ctx = c.getContext('2d');
    this.fit();
    this.ro = new ResizeObserver(() => { this.fit(true); }); this.ro.observe(el);
    // Mouse: drag pans, wheel zooms, hover focuses, click opens.
    // Touch/pen: one finger pans, two fingers pinch-zoom, a tap selects (onTap).
    let drag = null, pinch = null;
    const pts = new Map();
    const pos = (ev) => { const b = c.getBoundingClientRect(); return { x: ev.clientX - b.left, y: ev.clientY - b.top }; };
    c.style.touchAction = 'none';
    this.onWheel = (ev) => { ev.preventDefault(); this.anim = null; this.touchMove(); const f = Math.exp(-ev.deltaY * 0.0015); this.zoomAt(ev.offsetX, ev.offsetY, f); };
    this.onDown = (ev) => {
      const p = pos(ev); pts.set(ev.pointerId, p); this.anim = null;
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
        this.touchMove(); this.zoomAt(mx, my, d / pinch.d);
        pinch = { d, mx, my }; return;
      }
      if (drag && pts.has(ev.pointerId)) {
        const p = pos(ev), dx = p.x - drag.x, dy = p.y - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > (drag.touch ? 8 : 4)) drag.moved = true;
        if (drag.moved) { this.cam.x = drag.cx - dx / this.cam.k; this.cam.y = drag.cy - dy / this.cam.k; this.touchMove(); this.draw(); }
        return;
      }
      if (ev.pointerType !== 'mouse') return;
      const h = this.pick(ev.offsetX, ev.offsetY, 0);
      c.style.cursor = h < 0 ? 'grab' : 'pointer';
      if (!this.pinned && h !== this.focusI) this.setFocus(h);
    };
    this.onUp = (ev) => {
      const p = pos(ev); pts.delete(ev.pointerId);
      if (pts.size === 1) { // one finger left after a pinch: keep panning from here
        const q = [...pts.values()][0]; pinch = null; drag = { x: q.x, y: q.y, cx: this.cam.x, cy: this.cam.y, moved: true, touch: true }; return;
      }
      if (pts.size > 0) return;
      const d = drag; drag = null; pinch = null; c.style.cursor = this.focusI < 0 ? 'grab' : 'pointer';
      if (!d || d.moved) return;
      if (d.touch) { const h = this.pick(p.x, p.y, 14); this.onTap(h >= 0 ? this.ids[h] : null); return; }
      const h = this.pick(p.x, p.y, 0);
      if (h >= 0) this.onClick(this.ids[h]); else if (this.pinned) this.onTap(null);
    };
    this.onCancel = (ev) => { pts.delete(ev.pointerId); if (!pts.size) { drag = null; pinch = null; } };
    this.onLeave = (ev) => { if (ev.pointerType === 'mouse' && !drag && this.focusI >= 0 && !this.pinned) this.setFocus(-1); };
    c.addEventListener('wheel', this.onWheel, { passive: false });
    c.addEventListener('pointerdown', this.onDown); c.addEventListener('pointermove', this.onMove);
    c.addEventListener('pointerup', this.onUp); c.addEventListener('pointercancel', this.onCancel); c.addEventListener('pointerleave', this.onLeave);
  }
  // While panning or zooming a large graph, skip the faint background edges and bring them back when it settles.
  touchMove() {
    if (this.edges.length < 20000) return;
    this.moving = true; clearTimeout(this.mvT);
    this.mvT = setTimeout(() => { this.moving = false; this.draw(); }, 140);
  }
  setFocus(h) {
    if (h === this.focusI) return;
    this.prevI = this.focusI;
    this.focusI = h;
    this.nb = h < 0 ? null : new Set([...this.out[h], ...this.inn[h]]);
    this.fadeStart = performance.now(); this.fadeT = 0; this.draw();
  }
  highlight(id) { const i = id == null ? -1 : this.idx.get(id); this.pinned = i != null && i >= 0; this.setFocus(i == null ? -1 : i); }
  fit(keep) {
    const w = this.el.clientWidth || 600, h = this.el.clientHeight || 400, dpr = window.devicePixelRatio || 1;
    this.w = w; this.h = h; this.c.width = w * dpr; this.c.height = h * dpr; this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!keep || !this.cam) {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (let i = 0; i < this.xs.length; i++) { x0 = Math.min(x0, this.xs[i]); x1 = Math.max(x1, this.xs[i]); y0 = Math.min(y0, this.ys[i]); y1 = Math.max(y1, this.ys[i]); }
      const k = 0.86 * Math.min(w / (x1 - x0 || 1), h / (y1 - y0 || 1));
      this.k0 = k; this.home = { x: (x0 + x1) / 2, y: (y0 + y1) / 2, k };
      this.cam = { ...this.home };
    }
    this.draw();
  }
  clampK(k) { return Math.max(this.k0 * 0.5, Math.min(this.k0 * 80, k)); }
  zoomAt(sx, sy, f) {
    const k = this.clampK(this.cam.k * f);
    const wx = this.cam.x + (sx - this.w / 2) / this.cam.k, wy = this.cam.y + (sy - this.h / 2) / this.cam.k;
    this.cam.k = k; this.cam.x = wx - (sx - this.w / 2) / k; this.cam.y = wy - (sy - this.h / 2) / k; this.draw();
  }
  zoomBy(f) { this.animateTo({ x: this.cam.x, y: this.cam.y, k: this.clampK(this.cam.k * f) }, 220); }
  reset() { this.animateTo({ ...this.home }, 380); }
  animateTo(to, ms = 480) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) ms = 1;
    this.anim = { from: { ...this.cam }, to, t0: performance.now(), ms }; this.draw();
  }
  focus(id, zoom) {
    const i = this.idx.get(id); if (i == null) return;
    this.pinned = true; this.setFocus(i);
    this.animateTo({ x: this.xs[i], y: this.ys[i], k: this.clampK(this.k0 * zoom) });
  }
  sx(i) { return (this.xs[i] - this.cam.x) * this.cam.k + this.w / 2; }
  sy(i) { return (this.ys[i] - this.cam.y) * this.cam.k + this.h / 2; }
  r(i) { return Math.max(1.4, this.sz[i] * Math.pow(this.cam.k / this.k0, 0.5)); }
  pick(mx, my, extra = 0) {
    let best = -1, bd = Infinity;
    for (let i = 0; i < this.xs.length; i++) { const dx = this.sx(i) - mx, dy = this.sy(i) - my, d = dx * dx + dy * dy, rr = this.r(i) + 4 + extra; if (d < rr * rr && d < bd) { bd = d; best = i; } }
    return best;
  }
  draw() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.paint(); });
  }
  shapePath(ctx, i, x, y, r) {
    const s = this.shape[i];
    ctx.beginPath();
    if (s === 'diamond') { const q = r * 1.25; ctx.moveTo(x, y - q); ctx.lineTo(x + q, y); ctx.lineTo(x, y + q); ctx.lineTo(x - q, y); ctx.closePath(); }
    else if (s === 'triangle') { const q = r * 1.3; ctx.moveTo(x, y - q); ctx.lineTo(x + q * 0.95, y + q * 0.62); ctx.lineTo(x - q * 0.95, y + q * 0.62); ctx.closePath(); }
    else ctx.arc(x, y, r, 0, 6.2832);
  }
  node(ctx, i, x, y, r) {
    const T = this.theme;
    this.shapePath(ctx, i, x, y, r);
    if (this.shape[i] === 'ring') {
      ctx.fillStyle = T.bg; ctx.fill(); ctx.lineWidth = Math.max(1.1, Math.min(3, r * 0.36)); ctx.strokeStyle = this.col[i]; ctx.stroke();
    } else {
      ctx.fillStyle = this.col[i]; ctx.fill();
      if (r > 2.5) { ctx.lineWidth = 1; ctx.strokeStyle = T.bg; ctx.stroke(); }
    }
  }
  // A curved edge from a to b, ending at the rim of b, with its arrowhead queued.
  curve(ctx, a, b, arrows) {
    const x1 = this.sx(a), y1 = this.sy(a), x2 = this.sx(b), y2 = this.sy(b);
    const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1;
    const bend = Math.min(0.16 * L, 70), mx = (x1 + x2) / 2 - (dy / L) * bend, my = (y1 + y2) / 2 + (dx / L) * bend;
    const tx = x2 - mx, ty = y2 - my, tl = Math.hypot(tx, ty) || 1, rb = this.r(b) + 2;
    const ex = x2 - (tx / tl) * rb, ey = y2 - (ty / tl) * rb;
    ctx.moveTo(x1, y1); ctx.quadraticCurveTo(mx, my, ex, ey);
    arrows.push([ex, ey, tx / tl, ty / tl]);
  }
  paint() {
    const { ctx, edges, theme: T } = this;
    if (this.anim) {
      const a = this.anim, t = Math.min(1, (performance.now() - a.t0) / a.ms), e = ease(t);
      this.cam = { x: a.from.x + (a.to.x - a.from.x) * e, y: a.from.y + (a.to.y - a.from.y) * e, k: a.from.k * Math.pow(a.to.k / a.from.k, e) };
      if (t >= 1) this.anim = null; else this.draw();
    }
    if (this.fadeT < 1) { this.fadeT = Math.min(1, (performance.now() - this.fadeStart) / 160); if (this.fadeT < 1) this.draw(); }
    const fi = this.focusI, nb = this.nb, ft = ease(this.fadeT);
    const dimTo = fi >= 0 ? 1 : 0, dimFrom = this.prevI >= 0 ? 1 : 0;
    const dimAmt = dimFrom + (dimTo - dimFrom) * ft;
    ctx.clearRect(0, 0, this.w, this.h);
    const zoomed = this.cam.k / this.k0;

    // faint background edges, straight
    if (!this.moving) {
      const base = edges.length > 20000 ? 0.045 : 0.08;
      const alpha = base * (1 - 0.85 * dimAmt) * Math.min(2.4, 0.85 + zoomed * 0.2);
      if (alpha > 0.004) {
        ctx.globalAlpha = alpha; ctx.strokeStyle = T.ink; ctx.lineWidth = 0.7; ctx.beginPath();
        for (let j = 0; j < edges.length; j += 2) { const a = edges[j], b = edges[j + 1]; ctx.moveTo(this.sx(a), this.sy(a)); ctx.lineTo(this.sx(b), this.sy(b)); }
        ctx.stroke(); ctx.globalAlpha = 1;
      }
    }

    // nodes, smallest first so the big ones sit on top
    const order = this.bySize;
    for (let o = order.length - 1; o >= 0; o--) {
      const i = order[o];
      const x = this.sx(i), y = this.sy(i), r = this.r(i);
      if (x < -r - 2 || y < -r - 2 || x > this.w + r + 2 || y > this.h + r + 2) continue;
      const inFocus = fi < 0 || i === fi || nb.has(i);
      if (!inFocus && dimAmt > 0) { this.shapePath(ctx, i, x, y, r); ctx.globalAlpha = 1; ctx.fillStyle = T.bg; ctx.fill(); }
      ctx.globalAlpha = inFocus ? 1 : 1 - 0.82 * dimAmt;
      this.node(ctx, i, x, y, r);
    }
    ctx.globalAlpha = 1;

    // focused edges as curves with arrowheads, then the focus set redrawn on top
    if (fi >= 0) {
      const arrows = [];
      // Busy nodes get thinner, fainter curves so the picture stays readable.
      const many = this.inn[fi].length + this.out[fi].length;
      const ea = (0.25 + 0.75 * ft) * (many > 80 ? 0.5 : many > 30 ? 0.7 : 0.95);
      ctx.globalAlpha = ea;
      ctx.lineWidth = many > 30 ? 0.9 : 1.1; ctx.strokeStyle = T.muted; ctx.beginPath();
      for (const s of this.inn[fi]) this.curve(ctx, s, fi, arrows);
      ctx.stroke();
      const inArrows = arrows.splice(0);
      ctx.lineWidth = many > 30 ? 1 : 1.3; ctx.strokeStyle = T.acc; ctx.beginPath();
      for (const t of this.out[fi]) this.curve(ctx, fi, t, arrows);
      ctx.stroke();
      const head = (list, color) => {
        const s = 6.5; ctx.fillStyle = color; ctx.beginPath();
        for (const [ex, ey, ux, uy] of list) { ctx.moveTo(ex, ey); ctx.lineTo(ex - ux * s - uy * s * 0.45, ey - uy * s + ux * s * 0.45); ctx.lineTo(ex - ux * s + uy * s * 0.45, ey - uy * s - ux * s * 0.45); ctx.closePath(); }
        ctx.fill();
      };
      head(inArrows, T.muted); head(arrows, T.acc);
      ctx.globalAlpha = 1;
      for (const i of nb) this.node(ctx, i, this.sx(i), this.sy(i), this.r(i));
      const x = this.sx(fi), y = this.sy(fi), r = this.r(fi);
      this.node(ctx, fi, x, y, r);
      ctx.beginPath(); ctx.arc(x, y, r + 3.5, 0, 6.2832); ctx.lineWidth = 2; ctx.strokeStyle = T.ink; ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // labels with a halo, larger nodes first, skipping any that would overlap
    const boxes = [];
    const hit = (b) => { for (const o of boxes) if (b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]) return true; return false; };
    const label = (i, text, font, color, force) => {
      ctx.font = font;
      const r = this.r(i), w = ctx.measureText(text).width, y = this.sy(i);
      let x = this.sx(i) + r + 5;
      if (x + w > this.w - 4) x = this.sx(i) - r - 5 - w;
      const box = [x - 2, y - 8, x + w + 2, y + 8];
      if (box[2] < 0 || box[0] > this.w || box[3] < 0 || box[1] > this.h) return false;
      if (!force && hit(box)) return false;
      boxes.push(box);
      ctx.lineWidth = 4; ctx.strokeStyle = T.bg; ctx.lineJoin = 'round'; ctx.strokeText(text, x, y);
      ctx.fillStyle = color; ctx.fillText(text, x, y);
      return true;
    };
    ctx.textBaseline = 'middle';
    if (fi >= 0) {
      label(fi, this.full[fi], `600 13px ${T.font}`, T.ink, true);
      const ns = [...nb].sort((a, b) => this.sz[b] - this.sz[a]);
      for (const i of ns.slice(0, 80)) label(i, this.lab[i], `12px ${T.font}`, T.sub, false);
    } else {
      let shown = 0;
      for (const i of this.bySize) {
        if (shown > 240) break;
        const r = this.r(i);
        if (r < this.labelMin) continue;
        if (label(i, this.lab[i], `${r > 11 ? 500 : 400} 12px ${T.font}`, r > 11 ? T.ink : T.sub, false)) shown++;
      }
    }
  }
  kill() {
    cancelAnimationFrame(this.raf); this.ro.disconnect(); clearTimeout(this.mvT);
    const c = this.c; c.removeEventListener('wheel', this.onWheel); c.removeEventListener('pointerdown', this.onDown);
    c.removeEventListener('pointermove', this.onMove); c.removeEventListener('pointerup', this.onUp); c.removeEventListener('pointercancel', this.onCancel); c.removeEventListener('pointerleave', this.onLeave);
    c.remove();
  }
}
