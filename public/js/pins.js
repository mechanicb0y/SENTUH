// Interactive pin-field background, like a pin-art toy / refreshable Braille display.
// Pins rise under the pointer, ripple on tap, and now and then spell a word in Braille.
import { toCells, dotOffsets } from './braille.js';

export function mountPins(host, opts = {}) {
  const o = {
    spacing: 26, radius: 120, words: ['sentuh'], wordEvery: 7000, wordArea: null, tint: 'paper', intensity: 1, ...opts,
  };
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const cv = document.createElement('canvas');
  host.appendChild(cv);
  const ctx = cv.getContext('2d');
  let W = 0, H = 0, dpr = 1, cols = 0, rows = 0, S = o.spacing;
  let h = new Float32Array(0), target = new Float32Array(0), word = new Float32Array(0);
  const pointer = { x: -9999, y: -9999, active: false, last: 0 };
  const ripples = [];
  let sprites = [];
  let wordTimer = 0, wordState = null, raf = 0, last = performance.now(), visible = true;

  const palettes = {
    paper: { base: [214, 205, 189], top: [251, 248, 242], shade: [29, 42, 43], hi: [255, 255, 255], restA: 0.55 },
    dark: { base: [52, 68, 66], top: [120, 160, 148], shade: [0, 0, 0], hi: [210, 236, 226], restA: 0.6 },
  };
  const P = palettes[o.tint] || palettes.paper;
  const LEVELS = 24;

  function buildSprites() {
    sprites = [];
    const size = Math.ceil(S * dpr);
    for (let i = 0; i < LEVELS; i++) {
      const t = i / (LEVELS - 1);
      const c = document.createElement('canvas');
      c.width = c.height = size;
      const g = c.getContext('2d');
      const cx = size / 2, cy = size / 2;
      const r = (1.5 + t * 2.6) * dpr * (S / 26);
      // drop shadow grows with height
      if (t > 0.02) {
        g.fillStyle = `rgba(${P.shade.join(',')},${0.1 + 0.18 * t})`;
        g.beginPath(); g.arc(cx + t * 1.6 * dpr, cy + t * 2.2 * dpr, r * 1.02, 0, Math.PI * 2); g.fill();
      }
      const mix = (a, b, k) => a.map((v, j) => Math.round(v + (b[j] - v) * k));
      const body = mix(P.base, P.top, Math.min(1, t * 1.3));
      const grad = g.createRadialGradient(cx - r * 0.35, cy - r * 0.4, r * 0.1, cx, cy, r);
      grad.addColorStop(0, `rgba(${mix(body, P.hi, 0.55 * t).join(',')},1)`);
      grad.addColorStop(1, `rgba(${body.join(',')},1)`);
      g.globalAlpha = P.restA + (1 - P.restA) * Math.min(1, t * 2);
      g.fillStyle = grad;
      g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill();
      if (t > 0.05) {
        g.globalAlpha = 0.25 * t;
        g.strokeStyle = `rgb(${P.shade.join(',')})`;
        g.lineWidth = 0.6 * dpr;
        g.stroke();
      }
      sprites.push(c);
    }
  }

  function resize() {
    const r = host.getBoundingClientRect();
    W = Math.max(1, r.width); H = Math.max(1, r.height);
    dpr = Math.min(2, window.devicePixelRatio || 1);
    S = W < 640 ? Math.round(o.spacing * 0.85) : o.spacing;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    cols = Math.ceil(W / S) + 1; rows = Math.ceil(H / S) + 1;
    h = new Float32Array(cols * rows); target = new Float32Array(cols * rows); word = new Float32Array(cols * rows);
    wordState = null; wordTimer = 1200;
    buildSprites();
  }

  function placeWord() {
    const text = o.words[Math.floor(Math.random() * o.words.length)];
    const { cells } = toCells(text);
    const wCols = cells.length * 3 - 1, wRows = 3;
    const area = (o.wordArea && o.wordArea(W, H)) || { x: 0, y: 0, w: W, h: H };
    const gx0 = Math.floor(area.x / S) + 1, gy0 = Math.floor(area.y / S) + 1;
    const gx1 = Math.floor((area.x + area.w) / S) - wCols - 1, gy1 = Math.floor((area.y + area.h) / S) - wRows - 1;
    if (gx1 < gx0 || gy1 < gy0) return null;
    const gx = gx0 + Math.floor(Math.random() * (gx1 - gx0 + 1));
    const gy = gy0 + Math.floor(Math.random() * (gy1 - gy0 + 1));
    const idx = [];
    cells.forEach((c, ci) => {
      for (const d of dotOffsets(c.dots, { dotPitch: 1 })) idx.push((gy + d.y) * cols + gx + ci * 3 + d.x);
    });
    return { idx, t: 0, hold: 4200 };
  }

  function step(dt, now) {
    const fall = Math.min(1, dt / 420);
    target.fill(0);
    // ambient breathing
    const tt = now / 1000;
    if (!reduce) {
      for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
        const v = Math.sin(x * 0.23 + y * 0.17 - tt * 0.7) * Math.sin(y * 0.11 - tt * 0.35 + x * 0.05);
        target[y * cols + x] = Math.max(0, v) * 0.08 * o.intensity;
      }
    }
    // pointer press
    if (pointer.active && now - pointer.last < 2500) {
      const R = o.radius;
      const x0 = Math.max(0, Math.floor((pointer.x - R) / S)), x1 = Math.min(cols - 1, Math.ceil((pointer.x + R) / S));
      const y0 = Math.max(0, Math.floor((pointer.y - R) / S)), y1 = Math.min(rows - 1, Math.ceil((pointer.y + R) / S));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const d = Math.hypot(x * S - pointer.x, y * S - pointer.y);
        if (d < R) { const f = 1 - d / R; const i = y * cols + x; target[i] = Math.max(target[i], f * f * (3 - 2 * f) * 0.9); }
      }
    }
    // ripples
    for (let k = ripples.length - 1; k >= 0; k--) {
      const r = ripples[k];
      r.r += dt * 0.42;
      r.a *= Math.pow(0.9975, dt);
      if (r.a < 0.03) { ripples.splice(k, 1); continue; }
      const band = 34;
      const x0 = Math.max(0, Math.floor((r.x - r.r - band) / S)), x1 = Math.min(cols - 1, Math.ceil((r.x + r.r + band) / S));
      const y0 = Math.max(0, Math.floor((r.y - r.r - band) / S)), y1 = Math.min(rows - 1, Math.ceil((r.y + r.r + band) / S));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const d = Math.abs(Math.hypot(x * S - r.x, y * S - r.y) - r.r);
        if (d < band) { const i = y * cols + x; target[i] = Math.max(target[i], (1 - d / band) * r.a); }
      }
    }
    // braille word
    if (o.words.length) {
      wordTimer -= dt;
      if (!wordState && wordTimer <= 0) { wordState = placeWord(); wordTimer = o.wordEvery; }
      if (wordState) {
        wordState.t += dt;
        const up = Math.min(1, wordState.t / 900);
        const down = wordState.t > 900 + wordState.hold ? Math.max(0, 1 - (wordState.t - 900 - wordState.hold) / 900) : 1;
        const k = up * down;
        // pins rise one after another, like a display refreshing
        wordState.idx.forEach((i, n) => {
          const delay = Math.min(1, Math.max(0, (wordState.t - n * 35) / 500));
          target[i] = Math.max(target[i], k * delay);
        });
        if (down <= 0) wordState = null;
      }
    }
    for (let i = 0; i < h.length; i++) {
      const d = target[i] - h[i];
      h[i] += d * (d > 0 ? Math.min(1, dt / 90) : fall);
    }
  }

  function draw() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    const half = (S * dpr) / 2;
    for (let y = 0; y < rows; y++) {
      const py = y * S * dpr - half;
      for (let x = 0; x < cols; x++) {
        const v = h[y * cols + x];
        const lv = Math.max(0, Math.min(LEVELS - 1, Math.round(v * (LEVELS - 1))));
        ctx.drawImage(sprites[lv], x * S * dpr - half, py - v * 1.2 * dpr);
      }
    }
  }

  function frame(now) {
    const dt = Math.min(60, now - last);
    last = now;
    step(dt, now);
    draw();
    raf = visible ? requestAnimationFrame(frame) : 0;
  }

  const toLocal = (e) => {
    const r = host.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const onMove = (e) => { const p = toLocal(e); pointer.x = p.x; pointer.y = p.y; pointer.active = true; pointer.last = performance.now(); };
  const onLeave = () => { pointer.active = false; };
  const onDown = (e) => { const p = toLocal(e); ripples.push({ x: p.x, y: p.y, r: 0, a: 0.85 }); if (ripples.length > 5) ripples.shift(); };

  window.addEventListener('pointermove', onMove, { passive: true });
  window.addEventListener('pointerdown', onDown, { passive: true });
  document.addEventListener('pointerleave', onLeave);
  window.addEventListener('blur', onLeave);
  const ro = new ResizeObserver(resize);
  ro.observe(host);
  document.addEventListener('visibilitychange', () => {
    visible = !document.hidden;
    if (visible && !raf) { last = performance.now(); raf = requestAnimationFrame(frame); }
  });
  resize();
  if (reduce) { wordState = placeWord(); if (wordState) wordState.t = 1000; step(16, 0); draw(); }
  raf = requestAnimationFrame(frame);
  return {
    pulse(x, y) { ripples.push({ x, y, r: 0, a: 1 }); },
    destroy() { cancelAnimationFrame(raf); ro.disconnect(); window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerdown', onDown); cv.remove(); },
  };
}
