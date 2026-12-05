// Local relief generator: works offline and costs no credits.
// Photo -> subject mask (background estimated from the border) -> soft "pillow" body + surface detail -> closed heightfield solid.
import * as THREE from 'three';

function loadImage(src) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = rej;
    img.src = src;
  });
}

function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let acc = 0, n = 0;
    for (let x = -r; x < w; x++) {
      if (x + r < w) { acc += src[y * w + x + r]; n++; }
      if (x - r - 1 >= 0) { acc -= src[y * w + x - r - 1]; n--; }
      if (x >= 0) tmp[y * w + x] = acc / n;
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0, n = 0;
    for (let y = -r; y < h; y++) {
      if (y + r < h) { acc += tmp[(y + r) * w + x]; n++; }
      if (y - r - 1 >= 0) { acc -= tmp[(y - r - 1) * w + x]; n--; }
      if (y >= 0) out[y * w + x] = acc / n;
    }
  }
  return out;
}

/** Two-pass chamfer distance transform (inside distance to the background). */
function distance(mask, w, h) {
  const INF = 1e9, d = new Float32Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = mask[i] ? INF : 0;
  const a = 1, b = Math.SQRT2;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; if (!d[i]) continue;
    let v = d[i];
    if (x > 0) v = Math.min(v, d[i - 1] + a);
    if (y > 0) v = Math.min(v, d[i - w] + a);
    if (x > 0 && y > 0) v = Math.min(v, d[i - w - 1] + b);
    if (x < w - 1 && y > 0) v = Math.min(v, d[i - w + 1] + b);
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1) v = Math.min(v, 1);
    d[i] = v;
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const i = y * w + x; if (!d[i]) continue;
    let v = d[i];
    if (x < w - 1) v = Math.min(v, d[i + 1] + a);
    if (y < h - 1) v = Math.min(v, d[i + w] + a);
    if (x < w - 1 && y < h - 1) v = Math.min(v, d[i + w + 1] + b);
    if (x > 0 && y < h - 1) v = Math.min(v, d[i + w - 1] + b);
    d[i] = v;
  }
  return d;
}

function largestComponent(mask, w, h) {
  const label = new Int32Array(w * h);
  let best = 0, bestSize = 0, cur = 0;
  const stack = [];
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] || label[i]) continue;
    cur++; let size = 0; stack.push(i); label[i] = cur;
    while (stack.length) {
      const j = stack.pop(); size++;
      const x = j % w, y = (j / w) | 0;
      const nb = [x > 0 ? j - 1 : -1, x < w - 1 ? j + 1 : -1, y > 0 ? j - w : -1, y < h - 1 ? j + w : -1];
      for (const k of nb) if (k >= 0 && mask[k] && !label[k]) { label[k] = cur; stack.push(k); }
    }
    if (size > bestSize) { bestSize = size; best = cur; }
  }
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = label[i] === best ? 1 : 0;
  // Fill holes: background not connected to the border becomes subject
  const outside = new Uint8Array(w * h);
  for (let x = 0; x < w; x++) { stack.push(x, (h - 1) * w + x); }
  for (let y = 0; y < h; y++) { stack.push(y * w, y * w + w - 1); }
  while (stack.length) {
    const j = stack.pop();
    if (outside[j] || out[j]) continue;
    outside[j] = 1;
    const x = j % w, y = (j / w) | 0;
    if (x > 0) stack.push(j - 1); if (x < w - 1) stack.push(j + 1);
    if (y > 0) stack.push(j - w); if (y < h - 1) stack.push(j + w);
  }
  for (let i = 0; i < out.length; i++) if (!outside[i]) out[i] = 1;
  return { mask: out, area: bestSize };
}

/**
 * Builds a height map from a photo.
 * opts: { sensitivity 0..1, detail 0..1, invert:boolean, keepBackground:boolean, res }
 */
export async function reliefFromPhoto(src, opts = {}) {
  const { sensitivity = 0.5, detail = 0.35, res = 160, keepBackground = false } = opts;
  const img = await loadImage(src);
  const scale = res / Math.max(img.width, img.height);
  const w = Math.max(16, Math.round(img.width * scale)), h = Math.max(16, Math.round(img.height * scale));
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;

  // Background colour = median of the border pixels
  const border = [];
  for (let x = 0; x < w; x++) { border.push(x, (h - 1) * w + x); }
  for (let y = 0; y < h; y++) { border.push(y * w, y * w + w - 1); }
  const ch = [0, 1, 2].map((c) => border.map((i) => px[i * 4 + c]).sort((a, b) => a - b)[border.length >> 1]);
  const dists = new Float32Array(w * h);
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
    dists[i] = Math.sqrt((r - ch[0]) ** 2 + (g - ch[1]) ** 2 + (b - ch[2]) ** 2);
    lum[i] = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  }
  const borderD = border.map((i) => dists[i]).sort((a, b) => a - b);
  const noise = borderD[Math.floor(borderD.length * 0.9)];
  const thr = Math.max(18, noise * (0.9 + (1 - sensitivity) * 1.4) + 8);
  const soft = boxBlur(dists, w, h, 1);
  let mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i++) mask[i] = soft[i] > thr ? 1 : 0;
  let comp = largestComponent(mask, w, h);
  if (keepBackground || comp.area < w * h * 0.02) {
    mask = new Uint8Array(w * h).fill(1);
  } else {
    // smooth the outline so it is pleasant to trace with a finger
    const sm = boxBlur(Float32Array.from(comp.mask), w, h, 2);
    for (let i = 0; i < mask.length; i++) mask[i] = sm[i] > 0.5 ? 1 : 0;
    mask = largestComponent(mask, w, h).mask;
  }

  const dist = distance(mask, w, h);
  let maxD = 0;
  for (const v of dist) if (v > maxD) maxD = v;
  // Surface detail = local contrast (high-pass of luminance), gives fur, windows, petals etc.
  const blurL = boxBlur(lum, w, h, 3);
  const hp = new Float32Array(w * h);
  let maxHp = 1e-6;
  for (let i = 0; i < hp.length; i++) { hp[i] = lum[i] - blurL[i]; maxHp = Math.max(maxHp, Math.abs(hp[i])); }
  const height = new Float32Array(w * h);
  const rim = Math.max(2, maxD * 0.18);
  for (let i = 0; i < height.length; i++) {
    if (!mask[i]) { height[i] = 0; continue; }
    const t = Math.min(1, dist[i] / Math.max(1, maxD));
    const pillow = Math.sqrt(1 - (1 - t) * (1 - t)); // round shoulder
    const edge = Math.min(1, dist[i] / rim);         // crisp, findable outline
    const det = (-hp[i] / maxHp) * 0.5;              // dark lines dip, light areas rise
    height[i] = Math.max(0.12, 0.35 * edge + 0.65 * pillow * (1 - detail) + detail * (0.45 * pillow + 0.55 * (0.5 + det) * edge));
  }
  const sm = boxBlur(height, w, h, 1);
  for (let i = 0; i < sm.length; i++) if (!mask[i]) sm[i] = 0;
  const preview = cv;
  const imgData = ctx.createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const v = mask[i] ? 60 + sm[i] * 195 : 245;
    imgData.data.set([v, v, v, 255], i * 4);
  }
  ctx.putImageData(imgData, 0, 0);
  return { w, h, height: sm, mask, preview: preview.toDataURL(), coverage: mask.reduce((a, b) => a + b, 0) / (w * h) };
}

/**
 * Closed solid from a height map (values 0..1). Size in mm: width x depth, heights 0..1 scaled later by the tile.
 * Background cells sit at 0 so only the subject rises from the tile.
 */
export function heightfieldGeometry(hm, widthMm = 50) {
  const { w, h, height } = hm;
  const cell = widthMm / (w - 1);
  const depthMm = cell * (h - 1);
  // Heights are normalised 0..1; the tile scales them to the chosen relief height in mm.
  const base = -0.1; // sinks into the tile so the parts fuse into one solid
  const top = (x, y) => { const v = height[y * w + x]; return v > 0 ? v : -0.02; }; // background hides just under the tile surface
  const pos = [];
  const v = (x, y, z) => pos.push(x * cell - widthMm / 2, depthMm / 2 - y * cell, z);
  // top surface
  for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) {
    const a = top(x, y), b = top(x + 1, y), c = top(x, y + 1), d = top(x + 1, y + 1);
    v(x, y, a); v(x, y + 1, c); v(x + 1, y, b);
    v(x + 1, y, b); v(x, y + 1, c); v(x + 1, y + 1, d);
  }
  // bottom
  v(0, 0, base); v(w - 1, 0, base); v(0, h - 1, base);
  v(w - 1, 0, base); v(w - 1, h - 1, base); v(0, h - 1, base);
  // sides
  const side = (x0, y0, x1, y1) => {
    const t0 = top(x0, y0), t1 = top(x1, y1);
    v(x0, y0, base); v(x0, y0, t0); v(x1, y1, base);
    v(x1, y1, base); v(x0, y0, t0); v(x1, y1, t1);
  };
  for (let x = 0; x < w - 1; x++) { side(x + 1, 0, x, 0); side(x, h - 1, x + 1, h - 1); }
  for (let y = 0; y < h - 1; y++) { side(0, y, 0, y + 1); side(w - 1, y + 1, w - 1, y); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return g;
}
