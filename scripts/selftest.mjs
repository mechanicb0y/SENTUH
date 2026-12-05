// Self-test: builds a tile in Node with the same code the browser uses, exports STL + 3MF,
// and checks that every part is a closed, outward-facing solid that slicers accept.
import fs from 'node:fs';
import { unzipSync, strFromU8 } from 'fflate';
import { buildTile, estimate, toSTL, to3MF, signedVolume, buildCalibrationStrip } from '../public/js/tile3d.js';
import { toCells, cellsPerLine } from '../public/js/braille.js';

function edgeCheck(g) {
  const p = g.attributes.position.array;
  const key = (i) => `${Math.round(p[i] * 1e4)},${Math.round(p[i + 1] * 1e4)},${Math.round(p[i + 2] * 1e4)}`;
  const edges = new Map();
  let degenerate = 0;
  for (let i = 0; i < p.length; i += 9) {
    const v = [key(i), key(i + 3), key(i + 6)];
    if (v[0] === v[1] || v[1] === v[2] || v[0] === v[2]) { degenerate++; continue; }
    for (let k = 0; k < 3; k++) {
      const a = v[k], b = v[(k + 1) % 3];
      const e = a < b ? a + '|' + b : b + '|' + a;
      edges.set(e, (edges.get(e) || 0) + 1);
    }
  }
  let open = 0;
  for (const n of edges.values()) if (n % 2) open++;
  return { open, degenerate };
}

let fail = 0;
const ok = (c, m) => { console.log((c ? '  ok   ' : '  FAIL ') + m); if (!c) fail++; };

for (const opts of [{}, { width: 120, depth: 90 }, { width: 50, depth: 40, ring: false }, { embedTag: false }, { width: 200, depth: 150, thickness: 4 }]) {
  const tile = buildTile({ braille: 'bunga raya', ...opts }, null);
  console.log(`\nTile ${tile.options.width}x${tile.options.depth} ring=${tile.options.ring} embed=${tile.options.embedTag}`);
  for (const part of tile.parts) {
    const { open, degenerate } = edgeCheck(part.geometry);
    ok(open === 0 && signedVolume(part.geometry) > 0, `${part.name}: closed=${open === 0} outward=${signedVolume(part.geometry) > 0} (degenerate tris ${degenerate})`);
  }
  const e = estimate(tile);
  console.log(`  braille ${tile.braille.used}/${tile.braille.capacity} cells, ${tile.braille.dots} dots; ${e.grams.toFixed(1)} g, ${Math.round(e.seconds / 60)} min, RM ${e.cost.toFixed(2)}${tile.pause ? `, pause before layer ${tile.pause.beforeLayer}` : ''}`);
  const stl = Buffer.from(await toSTL(tile).arrayBuffer());
  ok(stl.length === 84 + stl.readUInt32LE(80) * 50, `STL size consistent (${(stl.length / 1024).toFixed(0)} KB)`);
  const z = unzipSync(new Uint8Array(await to3MF(tile).arrayBuffer()));
  const model = strFromU8(z['3D/3dmodel.model']);
  ok(Boolean(z['[Content_Types].xml'] && z['_rels/.rels']) && /unit="millimeter"/.test(model), `3MF package valid (${(model.length / 1024).toFixed(0)} KB xml)`);
}

// Braille counting
const cases = [['bunga raya', 10], ['penyu', 5], ['abc 123', 8], ['Kuala Lumpur', 12]];
console.log('\nBraille counting');
for (const [t, n] of cases) ok(toCells(t).cells.length === n, `"${t}" -> ${toCells(t).cells.length} cells (expected ${n})`);
ok(cellsPerLine(72) === 12, `72 mm strip holds ${cellsPerLine(72)} cells (expected 12)`);

const strip = buildCalibrationStrip();
ok(strip.parts.length === 5, 'Braille test strip has base + 4 rows');
fs.mkdirSync('data/selftest', { recursive: true });
fs.writeFileSync('data/selftest/tile-80x60.3mf', Buffer.from(await to3MF(buildTile({ braille: 'bunga raya' }, null)).arrayBuffer()));
fs.writeFileSync('data/selftest/tile-80x60.stl', Buffer.from(await toSTL(buildTile({ braille: 'bunga raya' }, null)).arrayBuffer()));
console.log(`\n${fail ? fail + ' check(s) FAILED' : 'All checks passed'}. Sample files in data/selftest/`);
process.exit(fail ? 1 : 0);
