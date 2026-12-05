// Builds the Petronas Twin Towers showcase model as a touch relief (STL, millimetre-free units = metres).
// Front half of each tower, flat back, so it lies on the tile like a bas-relief:
// X = across the facade, Y = up the building, Z = out of the tile.
// Run: node scripts/make-petronas.mjs seed/models/petronas-towers.stl
import fs from 'node:fs';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const out = process.argv[2] || 'petronas-towers.stl';
const H = 375;           // roof of the towers (m); the pinnacles reach 452
const R = 23;            // outer radius of the 8-point star floor plan
const GAP = 58.4;        // length of the skybridge between the towers
const CX = R + GAP / 2;  // tower centre from the middle

/** 8-point star (two squares turned 45°) with a round lobe in each inner corner, like the real floor plan. */
function starPlan(r) {
  const pts = [];
  const inner = r * Math.cos(Math.PI / 4) / Math.cos(Math.PI / 8);
  const steps = 16 * 6;
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    // distance to the star outline at angle a
    const k = ((a % (Math.PI / 4)) + Math.PI / 4) % (Math.PI / 4);
    const t = Math.abs(k - Math.PI / 8) / (Math.PI / 8);   // 1 at a point, 0 at an inner corner
    const star = inner + (r - inner) * t;
    const lobe = inner + r * 0.12 * Math.cos(((1 - t) * Math.PI) / 2) ** 2 * (t < 0.45 ? 1 : 0); // rounded inner corners
    pts.push([Math.cos(a) * Math.max(star, lobe), Math.sin(a) * Math.max(star, lobe)]);
  }
  return pts;
}

/** Keep the half with z >= 0 (polygon in x,z), closing it along z = 0. */
function frontHalf(pts) {
  const res = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    const pin = p[1] >= 0, qin = q[1] >= 0;
    if (pin) res.push(p);
    if (pin !== qin) { const t = p[1] / (p[1] - q[1]); res.push([p[0] + (q[0] - p[0]) * t, 0]); }
  }
  return res;
}

/** Prism from a polygon in the x,z plane, between heights y0 and y1. */
function prism(poly, y0, y1, dx = 0) {
  const shape = poly.map(([x, z]) => new THREE.Vector2(x + dx, z));
  const tris = THREE.ShapeUtils.triangulateShape(shape, []);
  const pos = [];
  const v = (p, y) => [p.x, y, p.y];
  for (const [a, b, c] of tris) {
    pos.push(...v(shape[a], y1), ...v(shape[c], y1), ...v(shape[b], y1));   // top
    pos.push(...v(shape[a], y0), ...v(shape[b], y0), ...v(shape[c], y0));   // bottom
  }
  for (let i = 0; i < shape.length; i++) {
    const p = shape[i], q = shape[(i + 1) % shape.length];
    pos.push(...v(p, y0), ...v(q, y1), ...v(q, y0));
    pos.push(...v(p, y0), ...v(p, y1), ...v(q, y1));
  }
  return fixWinding(pos);
}
/** Make every triangle face outwards (positive volume), whatever way the polygon was wound. */
function fixWinding(pos) {
  let vol = 0;
  for (let i = 0; i < pos.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = pos.slice(i, i + 9);
    vol += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  if (vol < 0) for (let i = 0; i < pos.length; i += 9) for (let k = 0; k < 3; k++) { const t = pos[i + 3 + k]; pos[i + 3 + k] = pos[i + 6 + k]; pos[i + 6 + k] = t; }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return g;
}
const circle = (r, n = 24) => Array.from({ length: n }, (_, i) => [Math.cos((i / n) * Math.PI * 2) * r, Math.sin((i / n) * Math.PI * 2) * r]);
const box = (x0, x1, y0, y1, z1) => prism([[x0, 0], [x1, 0], [x1, z1], [x0, z1]], y0, y1);

// Setbacks: the tower steps in near the top, then a round crown and the pinnacle
const TIERS = [[0, 0.62, 1.0], [0.62, 0.74, 0.9], [0.74, 0.82, 0.79], [0.82, 0.88, 0.67], [0.88, 0.93, 0.55], [0.93, 0.97, 0.43], [0.97, 1.0, 0.3]];
const parts = [];
for (const side of [-1, 1]) {
  const cx = side * CX;
  for (const [a, b, s] of TIERS) parts.push(prism(frontHalf(starPlan(R * s)), a * H, b * H, cx));
  // the pinnacle, drawn thicker than real so a finger can find it, with rings like the real one
  parts.push(prism(frontHalf(circle(4.2)), H, 452, cx));
  for (const y of [395, 415, 432]) parts.push(prism(frontHalf(circle(6.5)), y, y + 3.5, cx));
  parts.push(prism(frontHalf(circle(6)), 445, 452, cx));
}
// Double-deck skybridge on floors 41 and 42 (about 170 m up), and its two-legged support
const inner = CX - R * 0.98;
parts.push(box(-inner, inner, 168, 180, 9));
parts.push(box(-inner, inner, 162, 165, 6));   // lower rail, a second ridge to feel the double deck
for (const side of [-1, 1]) {
  // leg from the middle of the bridge down to the tower at about floor 29
  const x0 = 0, y0 = 168, x1 = side * (inner + 2), y1 = 118, w = 3.2;
  const dx = x1 - x0, dy = y1 - y0, L = Math.hypot(dx, dy), nx = (-dy / L) * w, ny = (dx / L) * w;
  const quad = [[x0 - nx, y0 - ny], [x0 + nx, y0 + ny], [x1 + nx, y1 + ny], [x1 - nx, y1 - ny]];
  // build as a prism in x,y then swap axes: depth 5
  const g = prism(quad.map(([x, y]) => [x, y]), 0, 5);   // polygon in (x, z=y), extruded along y = depth
  const p = Array.from(g.attributes.position.array);
  for (let i = 0; i < p.length; i += 3) { const yy = p[i + 2], zz = p[i + 1]; p[i + 1] = yy; p[i + 2] = zz; }
  parts.push(fixWinding(p));
}
const g = mergeGeometries(parts, false);
// binary STL, Z up: the relief rests on its flat back (z = 0), the building rises along Y
const pos = g.attributes.position.array;
const n = pos.length / 9;
const buf = Buffer.alloc(84 + n * 50);
buf.write('SENTUH Petronas Twin Towers relief', 0);
buf.writeUInt32LE(n, 80);
let o = 84;
for (let t = 0; t < n; t++) {
  o += 12;
  for (let k = 0; k < 3; k++) {
    const i = t * 9 + k * 3;
    buf.writeFloatLE(pos[i], o); buf.writeFloatLE(pos[i + 1], o + 4); buf.writeFloatLE(pos[i + 2], o + 8);
    o += 12;
  }
  o += 2;
}
fs.writeFileSync(out, buf);
console.log(`${out}: ${n} triangles`);
