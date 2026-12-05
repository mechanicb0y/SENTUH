// Builds the printable touch tile (base + model + Braille + NFC ring) in millimetres, Z up.
// The same geometry drives the 3D preview, the STL/3MF export and the filament/time counting.
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { zipSync, strToU8 } from 'fflate';
import { SPEC, toCells, cellsPerLine, layoutLines, dotOffsets } from './braille.js';

export const DEFAULTS = {
  width: 80, depth: 60, thickness: 3, corner: 5, margin: 4,
  orientCut: true,
  braille: '', capitals: false, dotHeight: 0.5, maxLines: 2,
  divider: true,
  ring: true, tagDiameter: 25, ringHeight: 1.6, ringWall: 2.2, embedTag: true, layerHeight: 0.2,
  modelMaxHeight: 12, modelSink: 0.4,
  rotX: 0, rotZ: 0, mirror: false, modelScale: 1,
};

/* ------------------------------------------------------------------ helpers */

function shapeOutline(w, d, r, cut) {
  const s = new THREE.Shape();
  const x0 = -w / 2, x1 = w / 2, y0 = -d / 2, y1 = d / 2;
  const c = cut ? Math.min(9, Math.min(w, d) * 0.15) : 0; // clipped top-right corner = "this way up"
  s.moveTo(x0 + r, y0);
  s.lineTo(x1 - r, y0);
  s.quadraticCurveTo(x1, y0, x1, y0 + r);
  if (c) {
    s.lineTo(x1, y1 - c);
    s.lineTo(x1 - c, y1);
  } else {
    s.lineTo(x1, y1 - r);
    s.quadraticCurveTo(x1, y1, x1 - r, y1);
  }
  s.lineTo(x0 + r, y1);
  s.quadraticCurveTo(x0, y1, x0, y1 - r);
  s.lineTo(x0, y0 + r);
  s.quadraticCurveTo(x0, y0, x0 + r, y0);
  return s;
}

function slab(shape, z0, z1) {
  const g = new THREE.ExtrudeGeometry(shape, { depth: z1 - z0, bevelEnabled: false, curveSegments: 10 });
  g.translate(0, 0, z0);
  return g;
}

function lathe(points, segments) {
  const g = new THREE.LatheGeometry(points.map(([r, h]) => new THREE.Vector2(r, h)), segments);
  g.rotateX(Math.PI / 2); // lathe height (Y) -> Z
  return g;
}

/** Braille dot: a rounded dome, flat base, closed solid. */
function domeGeometry(diameter, height, sink) {
  const R = diameter / 2;
  const pts = [[0, -sink], [R, -sink], [R, 0]];
  const steps = 7;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const a = t * Math.PI / 2;
    pts.push([R * Math.cos(a), height * Math.sin(a)]);
  }
  pts[pts.length - 1][0] = 0;
  return lathe(pts, 18);
}

function ringGeometry(ri, ro, h, sink) {
  const rc = (ri + ro) / 2, rr = (ro - ri) / 2;
  const top = Math.max(0.2, h - rr);
  const pts = [[ri, -sink], [ro, -sink], [ro, top]];
  for (let i = 1; i < 8; i++) {
    const a = (i / 8) * Math.PI;
    pts.push([rc + rr * Math.cos(a), top + rr * Math.sin(a)]);
  }
  pts.push([ri, top], [ri, -sink]);
  return lathe(pts, 64);
}

function ridgeGeometry(length, radius, sink) {
  const g = new THREE.CylinderGeometry(radius, radius, length, 12, 1, false);
  g.rotateZ(Math.PI / 2);
  g.translate(0, 0, radius - sink - radius * 0.35);
  return g;
}

/** Non-indexed, position-only copy so all parts can be merged and exported the same way. */
export function plain(g) {
  let out = g.index ? g.toNonIndexed() : g.clone();
  for (const k of Object.keys(out.attributes)) if (k !== 'position') out.deleteAttribute(k);
  return out;
}

export function signedVolume(g) {
  const p = g.attributes.position.array;
  let v = 0;
  for (let i = 0; i < p.length; i += 9) {
    const ax = p[i], ay = p[i + 1], az = p[i + 2];
    const bx = p[i + 3], by = p[i + 4], bz = p[i + 5];
    const cx = p[i + 6], cy = p[i + 7], cz = p[i + 8];
    v += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return v / 6;
}

export function surfaceArea(g) {
  const p = g.attributes.position.array;
  let a = 0;
  for (let i = 0; i < p.length; i += 9) {
    const ux = p[i + 3] - p[i], uy = p[i + 4] - p[i + 1], uz = p[i + 5] - p[i + 2];
    const vx = p[i + 6] - p[i], vy = p[i + 7] - p[i + 1], vz = p[i + 8] - p[i + 2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    a += Math.sqrt(cx * cx + cy * cy + cz * cz) / 2;
  }
  return a;
}

/** Removes zero-area triangles (lathe poles) so STL files are perfectly clean. */
function dropDegenerate(g) {
  const p = g.attributes.position.array;
  const out = [];
  const same = (a, b) => Math.abs(p[a] - p[b]) < 1e-6 && Math.abs(p[a + 1] - p[b + 1]) < 1e-6 && Math.abs(p[a + 2] - p[b + 2]) < 1e-6;
  for (let i = 0; i < p.length; i += 9) {
    if (same(i, i + 3) || same(i + 3, i + 6) || same(i, i + 6)) continue;
    for (let k = 0; k < 9; k++) out.push(p[i + k]);
  }
  if (out.length === p.length) return g;
  const n = new THREE.BufferGeometry();
  n.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
  return n;
}

/** Makes every triangle face outwards (positive volume) so slicers read the solid correctly. */
function outward(g) {
  if (signedVolume(g) >= 0) return g;
  const p = g.attributes.position.array;
  for (let i = 0; i < p.length; i += 9) {
    for (let k = 0; k < 3; k++) { const t = p[i + 3 + k]; p[i + 3 + k] = p[i + 6 + k]; p[i + 6 + k] = t; }
  }
  g.attributes.position.needsUpdate = true;
  return g;
}

/* ------------------------------------------------------------------ mesh loading */

/** More triangles than this cannot be felt on a palm-sized tile, and only slow the browser and slicer down. */
export const MAX_MODEL_TRIS = 300_000;
const triCount = (g) => (g.index ? g.index.count : g.attributes.position.count) / 3;

/** Position-only copy, keeping the index; also unpacks interleaved / quantised glTF data. */
function positionsOnly(src) {
  const a = src.attributes.position;
  let arr;
  if (!a.isInterleavedBufferAttribute && !a.normalized && a.array instanceof Float32Array && a.itemSize === 3) arr = a.array.slice();
  else {
    arr = new Float32Array(a.count * 3);
    for (let i = 0; i < a.count; i++) { arr[i * 3] = a.getX(i); arr[i * 3 + 1] = a.getY(i); arr[i * 3 + 2] = a.getZ(i); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(arr, 3));
  if (src.index) g.setIndex(new THREE.BufferAttribute(Uint32Array.from(src.index.array), 1));
  return g;
}

/** Reduce a mesh to about `target` triangles with meshoptimizer, keeping its shape. */
export async function simplifyMesh(g, target) { return decimate(g, target); }
async function decimate(g, target) {
  // Weld split vertices (texture seams) first, or the simplifier treats every seam as an open edge
  const ig = mergeVertices(g, 1e-7);
  const { MeshoptSimplifier } = await import('three/addons/libs/meshopt_simplifier.module.js');
  await MeshoptSimplifier.ready;
  const idx = ig.index.array instanceof Uint32Array ? ig.index.array : Uint32Array.from(ig.index.array);
  const pos = ig.attributes.position.array;
  const [raw] = MeshoptSimplifier.simplify(idx, pos, 3, Math.max(3, Math.floor(target) * 3), 0.05);
  // Collapsing thin parts can leave pairs of faces on top of each other: remove both, which keeps the mesh closed
  const key = (t) => { const a = raw[t], b = raw[t + 1], c = raw[t + 2]; return a < b ? (b < c ? `${a},${b},${c}` : a < c ? `${a},${c},${b}` : `${c},${a},${b}`) : (a < c ? `${b},${a},${c}` : b < c ? `${b},${c},${a}` : `${c},${b},${a}`); };
  const seen = new Map();
  for (let t = 0; t < raw.length; t += 3) { const k = key(t); seen.set(k, (seen.get(k) || 0) + 1); }
  const keep = [];
  for (let t = 0; t < raw.length; t += 3) if (seen.get(key(t)) === 1) keep.push(raw[t], raw[t + 1], raw[t + 2]);
  const r = new THREE.BufferGeometry();
  r.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  r.setIndex(new THREE.BufferAttribute(Uint32Array.from(keep), 1));
  return r;
}

export async function loadMesh(url, ext, { maxTris = MAX_MODEL_TRIS } = {}) {
  ext = (ext || url.split('?')[0].split('.').pop()).toLowerCase();
  let geoms = [];
  if (ext === 'stl') geoms = [positionsOnly(await new STLLoader().loadAsync(url))];
  else geoms = loadParts(await loadRoot(url, ext));
  if (!geoms.length) throw new Error('The file has no mesh');
  const total = geoms.reduce((n, g) => n + triCount(g), 0);
  if (total > maxTris) geoms = await Promise.all(geoms.map((g) => decimate(g, (maxTris * triCount(g)) / total)));
  const parts = geoms.map(plain);
  const out = parts.length === 1 ? parts[0] : mergeGeometries(parts, false);
  out.userData.originalTris = Math.round(total);
  return out;
}

function loadParts(root) {
  root.updateMatrixWorld(true);
  const parts = [];
  root.traverse((o) => {
    if (o.isMesh && o.geometry?.attributes?.position) {
      const g = positionsOnly(o.geometry);
      g.applyMatrix4(o.matrixWorld);
      parts.push(g);
    }
  });
  return parts;
}

async function loadRoot(url, ext) {
  let root;
  if (ext === 'glb' || ext === 'gltf') {
    // Hi3D and many tools compress GLB with Draco or Meshopt: load the decoders only when needed
    const loader = new GLTFLoader();
    const [{ DRACOLoader }, { MeshoptDecoder }] = await Promise.all([
      import('three/addons/loaders/DRACOLoader.js'), import('three/addons/libs/meshopt_decoder.module.js'),
    ]);
    const draco = new DRACOLoader().setDecoderPath('/vendor/three/examples/jsm/libs/draco/gltf/');
    loader.setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder);
    root = (await loader.loadAsync(url)).scene;
    draco.dispose();
  } else if (ext === 'obj') root = await new OBJLoader().loadAsync(url);
  else if (ext === 'fbx') { const { FBXLoader } = await import('three/addons/loaders/FBXLoader.js'); root = await new FBXLoader().loadAsync(url); }
  else if (ext === '3mf') { const { ThreeMFLoader } = await import('three/addons/loaders/3MFLoader.js'); root = await new ThreeMFLoader().loadAsync(url); }
  else throw new Error('Unsupported mesh type: ' + ext);
  return root;
}

/** Best guess of which way is up for a mesh coming from Hi3D. */
export function autoOrient(g, kind) {
  g.computeBoundingBox();
  const s = new THREE.Vector3();
  g.boundingBox.getSize(s);
  if (kind === 'relief' || kind === 'local') {
    // Relief: thinnest axis is height
    if (s.x <= s.y && s.x <= s.z) return { rotX: 0, rotY: -90 };
    if (s.y <= s.x && s.y <= s.z) return { rotX: 90, rotY: 0 };
    return { rotX: 0, rotY: 0 };
  }
  // Figures from image-to-3D come Y-up (glTF convention)
  return { rotX: 90, rotY: 0 };
}

/* ------------------------------------------------------------------ the tile */

/**
 * Returns { parts: [{name, geometry}], layout, braille } in world mm.
 * model = { geometry, kind, baseRot: {rotX, rotY} } or null.
 */
export function buildTile(opts, model) {
  const o = { ...DEFAULTS, ...opts };
  const W = o.width, D = o.depth, T = o.thickness, m = o.margin;
  const parts = [];
  const shape = shapeOutline(W, D, o.corner, o.orientCut);

  /* Braille layout (counting happens here) */
  const usable = W - 2 * m;
  const perLine = cellsPerLine(usable);
  const { cells, dropped } = toCells(o.braille, { capitals: o.capitals });
  const lay = layoutLines(cells, perLine, o.maxLines);
  const lineH = 2 * SPEC.dotPitch + SPEC.dotDiameter;
  const nLines = Math.max(1, lay.lines.length);
  const stripH = (nLines - 1) * SPEC.linePitch + lineH;
  const stripBottom = -D / 2 + m;
  const stripTop = stripBottom + stripH;
  const dividerY = stripTop + 2.6;
  const zoneBottom = (o.divider ? dividerY + 1.6 : stripTop + 3);
  const zoneTop = D / 2 - m;

  /* NFC ring */
  const ri = o.tagDiameter / 2 + 0.6;
  const ro = ri + o.ringWall;
  const ringCx = W / 2 - m - ro;
  const ringCy = Math.min((zoneBottom + zoneTop) / 2, zoneTop - ro - (o.orientCut ? 3 : 0));
  const zoneRight = o.ring ? ringCx - ro - 3 : W / 2 - m;
  const zone = { x0: -W / 2 + m, x1: zoneRight, y0: zoneBottom, y1: zoneTop };

  /* Base, with a sealed pocket for the NFC tag if wanted */
  let pause = null;
  if (o.ring && o.embedTag) {
    const lh = o.layerHeight;
    const pocketDepth = Math.max(lh * 3, 0.6);
    let pocketTop = Math.round((T - 0.8) / lh) * lh;      // keep >= 0.8 mm roof
    let pocketBottom = Math.round((pocketTop - pocketDepth) / lh) * lh;
    if (pocketBottom < 0.6) { pocketBottom = 0.6; pocketTop = Math.max(pocketTop, pocketBottom + lh * 2); }
    const hole = new THREE.Path();
    hole.absarc(ringCx, ringCy, o.tagDiameter / 2 + 0.5, 0, Math.PI * 2, true);
    const shapeWithHole = shapeOutline(W, D, o.corner, o.orientCut);
    shapeWithHole.holes.push(hole);
    parts.push({ name: 'base', geometry: slab(shape, 0, pocketBottom) });
    parts.push({ name: 'base', geometry: slab(shapeWithHole, pocketBottom, pocketTop) });
    parts.push({ name: 'base', geometry: slab(shape, pocketTop, T) });
    const layer = Math.round(pocketTop / lh);
    pause = { z: +(pocketTop).toFixed(2), afterLayer: layer, beforeLayer: layer + 1, resumeZ: +(pocketTop + lh).toFixed(2), pocketDepth: +(pocketTop - pocketBottom).toFixed(2) };
  } else {
    parts.push({ name: 'base', geometry: slab(shape, 0, T) });
  }

  /* Braille dots */
  const dot = domeGeometry(SPEC.dotDiameter, o.dotHeight, 0.15);
  const dotGeos = [];
  let dotCount = 0;
  lay.lines.forEach((line, li) => {
    const topY = stripTop - SPEC.dotDiameter / 2 - li * SPEC.linePitch;
    line.forEach((cell, ci) => {
      const x = -W / 2 + m + SPEC.dotDiameter / 2 + ci * SPEC.cellPitch;
      for (const off of dotOffsets(cell.dots)) {
        const g = dot.clone();
        g.translate(x + off.x, topY - off.y, T);
        dotGeos.push(plain(g));
        dotCount++;
      }
    });
  });
  if (dotGeos.length) parts.push({ name: 'braille', geometry: mergeGeometries(dotGeos, false), separateShells: true });

  if (o.divider) {
    const g = ridgeGeometry(W - 2 * m, 0.55, 0.15);
    g.translate(0, dividerY, T);
    parts.push({ name: 'divider', geometry: g });
  }

  if (o.ring) {
    const g = ringGeometry(ri, ro, o.ringHeight, 0.15);
    g.translate(ringCx, ringCy, T);
    parts.push({ name: 'ring', geometry: g });
    const c = domeGeometry(3.2, 1.0, 0.15);
    c.translate(ringCx, ringCy, T);
    parts.push({ name: 'ring', geometry: c });
  }

  /* Model */
  let modelInfo = null;
  if (model?.geometry) {
    const g = plain(model.geometry);
    const base = model.baseRot || { rotX: 0, rotY: 0 };
    const r = new THREE.Matrix4();
    r.makeRotationX(THREE.MathUtils.degToRad(base.rotX + o.rotX));
    g.applyMatrix4(r);
    if (base.rotY) g.applyMatrix4(new THREE.Matrix4().makeRotationY(THREE.MathUtils.degToRad(base.rotY)));
    g.applyMatrix4(new THREE.Matrix4().makeRotationZ(THREE.MathUtils.degToRad(o.rotZ)));
    if (o.mirror) { g.scale(-1, 1, 1); }
    g.computeBoundingBox();
    const bb = g.boundingBox, size = new THREE.Vector3();
    bb.getSize(size);
    const zw = zone.x1 - zone.x0, zd = zone.y1 - zone.y0;
    const isLocal = model.kind === 'local';
    // A figure lying down fills the tile and is pressed flatter if it is deeper than the Height limit (like a relief),
    // so a face-up flower stays big instead of shrinking to fit the height.
    const isRelief = model.kind === 'relief' || isLocal || model.pose === 'lie';
    const sXY = Math.min(zw / size.x, zd / size.y) * Math.min(1, Math.max(0.3, o.modelScale));
    let sZ, sxy;
    if (isLocal) { sZ = o.modelMaxHeight; sxy = sXY; }
    else if (isRelief) { sZ = Math.min(o.modelMaxHeight, size.z * sXY) / size.z; sxy = sXY; }
    else { sxy = Math.min(sXY, o.modelMaxHeight / size.z); sZ = sxy; }
    g.translate(-(bb.min.x + bb.max.x) / 2, -(bb.min.y + bb.max.y) / 2, isLocal ? 0 : -bb.min.z);
    g.scale(sxy, sxy, sZ);
    // A standing figure rests on a small foot: sink it deeper so uneven bottoms (bottle feet, paws) fuse into the base
    const sink = model.pose === 'stand' ? Math.max(o.modelSink, Math.min(1.0, T * 0.4)) : o.modelSink;
    g.translate((zone.x0 + zone.x1) / 2, (zone.y0 + zone.y1) / 2, isLocal ? T : T - sink);
    if (o.mirror) outwardFlip(g);
    g.computeBoundingBox();
    const fs = new THREE.Vector3();
    g.boundingBox.getSize(fs);
    modelInfo = { size: { x: fs.x, y: fs.y, z: g.boundingBox.max.z - T }, triangles: g.attributes.position.count / 3 };
    parts.push({ name: 'model', geometry: g });
  }

  for (const p of parts) { p.geometry = outward(dropDegenerate(plain(p.geometry))); }

  return {
    parts,
    options: o,
    layout: { zone, ring: o.ring ? { x: ringCx, y: ringCy, ri, ro } : null, stripTop, stripBottom, dividerY },
    braille: { cells, dropped, perLine, lines: lay.lines, overflow: lay.overflow, totalLines: lay.totalLines, used: cells.length, capacity: perLine * o.maxLines, dots: dotCount },
    pause,
    model: modelInfo,
    height: T + Math.max(o.ring ? o.ringHeight : 0, o.dotHeight, modelInfo ? modelInfo.size.z : 0),
  };
}

function outwardFlip(g) {
  // Mirroring flips winding; outward() fixes it afterwards by volume sign.
  return g;
}

/* ------------------------------------------------------------------ print counting */

export const PRINTERS = {
  a1mini: { name: 'Bambu Lab A1 mini', bed: [180, 180, 180], flow: 6.5, layerSec: 2.2, startSec: 240 },
  a1: { name: 'Bambu Lab A1', bed: [256, 256, 256], flow: 7.5, layerSec: 2.4, startSec: 270 },
  p1s: { name: 'Bambu Lab P1S / X1C', bed: [256, 256, 256], flow: 9, layerSec: 2.0, startSec: 240 },
  ender3: { name: 'Creality Ender-3 class', bed: [220, 220, 250], flow: 3.2, layerSec: 3.0, startSec: 180 },
  prusa: { name: 'Prusa MK4 / Core One', bed: [250, 210, 220], flow: 7, layerSec: 2.2, startSec: 200 },
};

export const FILAMENTS = {
  pla: { name: 'PLA', density: 1.24 },
  petg: { name: 'PETG', density: 1.27 },
};

/**
 * Accurate-as-possible estimate from the real geometry:
 * walls/top/bottom are solid (shell), the inside is infill. Calibration factors come
 * from comparing with the slicer once.
 */
export function estimate(tile, { printer = 'a1mini', filament = 'pla', infill = 0.15, wall = 0.85, pricePerKg = 45, nfcCost = 0.5, kwhPrice = 0.45, watts = 90, calib = { g: 1, t: 1 } } = {}) {
  const pr = (typeof printer === 'object' && printer) || PRINTERS[printer] || PRINTERS.a1mini;
  const fil = FILAMENTS[filament] || FILAMENTS.pla;
  let volume = 0, printed = 0, area = 0;
  const per = {};
  const o0 = tile.options;
  for (const p of tile.parts) {
    const v = Math.abs(signedVolume(p.geometry));
    const a = surfaceArea(p.geometry);
    let shell;
    if (p.separateShells) shell = v; // many tiny dots: fully solid
    else if (p.name === 'base') {
      // The base may be split in slabs (NFC pocket); count its shells as one plate:
      // bottom 3 layers + top 4 layers + 2 wall loops around the edge.
      const T = o0.thickness, sliceT = Math.max(0.01, v) / Math.max(0.01, o0.width * o0.depth * 0.97);
      const footprint = o0.width * o0.depth * 0.97;
      const share = Math.min(1, sliceT / T);
      shell = Math.min(v, share * (footprint * (0.6 + 0.8) + 2 * (o0.width + o0.depth) * T * wall));
    } else shell = Math.min(v, a * wall);
    const pv = shell + Math.max(0, v - shell) * infill;
    volume += v; printed += pv; area += a;
    per[p.name] = (per[p.name] || 0) + pv;
  }
  // Overlap where parts sit into the base (sinks) is counted twice: remove it
  const o = tile.options;
  const overlapGuess = tile.model ? tile.model.size.x * tile.model.size.y * 0.55 * o.modelSink * 0.5 : 0;
  printed = Math.max(0, printed - overlapGuess);
  const purge = 0.25; // g, prime line
  const grams = (printed / 1000) * fil.density * calib.g + purge;
  const lengthM = (printed / (Math.PI * 0.875 * 0.875)) / 1000 * calib.g;
  const layers = Math.ceil(tile.height / (o.layerHeight || 0.2));
  const secs = (printed / pr.flow + layers * pr.layerSec + pr.startSec + (tile.pause ? 30 : 0)) * calib.t;
  const filamentCost = grams / 1000 * pricePerKg;
  const power = (watts / 1000) * (secs / 3600) * kwhPrice;
  const cost = filamentCost + (o.ring ? nfcCost : 0) + power;
  const fits = o.width <= pr.bed[0] && o.depth <= pr.bed[1] && tile.height <= pr.bed[2];
  return { volumeCm3: volume / 1000, printedCm3: printed / 1000, grams, lengthM, seconds: secs, layers, cost, filamentCost, power, nfc: o.ring ? nfcCost : 0, printer: pr, fits, perPart: per, area };
}

/* ------------------------------------------------------------------ export */

function mergedPositions(tile) {
  return mergeGeometries(tile.parts.map((p) => p.geometry), false).attributes.position.array;
}

export function toSTL(tile, name = 'SENTUH tile') {
  const p = mergedPositions(tile);
  const tris = p.length / 9;
  const buf = new ArrayBuffer(84 + tris * 50);
  const dv = new DataView(buf);
  const header = ('SENTUH ' + name).slice(0, 79);
  for (let i = 0; i < header.length; i++) dv.setUint8(i, header.charCodeAt(i) & 0x7f);
  dv.setUint32(80, tris, true);
  let off = 84;
  for (let i = 0; i < p.length; i += 9) {
    const ux = p[i + 3] - p[i], uy = p[i + 4] - p[i + 1], uz = p[i + 5] - p[i + 2];
    const vx = p[i + 6] - p[i], vy = p[i + 7] - p[i + 1], vz = p[i + 8] - p[i + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    dv.setFloat32(off, nx / l, true); dv.setFloat32(off + 4, ny / l, true); dv.setFloat32(off + 8, nz / l, true);
    off += 12;
    for (let k = 0; k < 9; k++) { dv.setFloat32(off, p[i + k], true); off += 4; }
    dv.setUint16(off, 0, true); off += 2;
  }
  return new Blob([buf], { type: 'model/stl' });
}

/** 3MF (units mm) with the whole tile as ONE object, placed on the bed centre. Opens in Bambu Studio, Orca, PrusaSlicer and Cura. */
export function to3MF(tile, { title = 'SENTUH tile', designer = 'SENTUH', bedCenter = [90, 90] } = {}) {
  const pos = mergedPositions(tile);
  const map = new Map();
  const verts = [];
  const tris = [];
  const idx = (x, y, z) => {
    const k = Math.round(x * 1e4) + ',' + Math.round(y * 1e4) + ',' + Math.round(z * 1e4);
    let i = map.get(k);
    if (i === undefined) { i = verts.length; map.set(k, i); verts.push('<vertex x="' + (x + bedCenter[0]).toFixed(4) + '" y="' + (y + bedCenter[1]).toFixed(4) + '" z="' + z.toFixed(4) + '"/>'); }
    return i;
  };
  for (let i = 0; i < pos.length; i += 9) {
    const a = idx(pos[i], pos[i + 1], pos[i + 2]);
    const b = idx(pos[i + 3], pos[i + 4], pos[i + 5]);
    const c = idx(pos[i + 6], pos[i + 7], pos[i + 8]);
    if (a === b || b === c || a === c) continue;
    tris.push('<triangle v1="' + a + '" v2="' + b + '" v3="' + c + '"/>');
  }
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
<metadata name="Title">${esc(title)}</metadata>
<metadata name="Designer">${esc(designer)}</metadata>
<metadata name="Application">SENTUH Studio</metadata>
<metadata name="CreationDate">${new Date().toISOString().slice(0, 10)}</metadata>
<resources><object id="1" name="${esc(title)}" type="model"><mesh><vertices>${verts.join('')}</vertices><triangles>${tris.join('')}</triangles></mesh></object></resources>
<build><item objectid="1"/></build>
</model>`;
  const files = {
    '[Content_Types].xml': strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`),
    '_rels/.rels': strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`),
    '3D/3dmodel.model': strToU8(model),
  };
  return new Blob([zipSync(files, { level: 6 })], { type: 'model/3mf' });
}

function esc(s) { return String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c])); }

/** Small calibration strip: the same letters at four dot heights, to pick the best one on the first print. */
export function buildCalibrationStrip(heights = [0.2, 0.35, 0.5, 0.65], word = 'sentuh') {
  const parts = [];
  const rows = heights.length;
  const { cells } = toCells(word);
  const W = 8 + 12 + cells.length * SPEC.cellPitch, rowH = 12, D = rows * rowH + 6, T = 2;
  parts.push({ name: 'base', geometry: slab(shapeOutline(W, D, 3, true), 0, T) });
  heights.forEach((h, r) => {
    const topY = D / 2 - 4 - r * rowH;
    const dot = domeGeometry(SPEC.dotDiameter, h, 0.15);
    const geos = [];
    // Row marker: number of short bars = row number, so you can tell rows apart by touch
    for (let k = 0; k <= r; k++) {
      const bar = ridgeGeometry(3, 0.5, 0.15);
      bar.rotateZ(Math.PI / 2);
      bar.translate(-W / 2 + 3 + k * 2, topY - 2.5, T);
      geos.push(plain(bar));
    }
    cells.forEach((cell, ci) => {
      const x = -W / 2 + 12 + ci * SPEC.cellPitch;
      for (const off of dotOffsets(cell.dots)) {
        const g = dot.clone();
        g.translate(x + off.x, topY - off.y, T);
        geos.push(plain(g));
      }
    });
    parts.push({ name: 'h' + h, geometry: mergeGeometries(geos, false), separateShells: true });
  });
  for (const p of parts) p.geometry = outward(dropDegenerate(plain(p.geometry)));
  return { parts, options: { ...DEFAULTS, width: W, depth: D, thickness: T, ring: false }, height: T + Math.max(...heights), model: null, pause: null };
}
