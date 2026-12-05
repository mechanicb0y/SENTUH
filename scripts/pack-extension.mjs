// Builds the helper's icon and zips the extension into public/downloads/ so the Studio can offer it.
// Run: node scripts/pack-extension.mjs
import fs from 'node:fs';
import path from 'node:path';
import { zipSync, zlibSync } from 'fflate';

const dir = path.resolve('extension');
// 128 px icon: SENTUH green tile with six Braille dots
const S = 128, px = new Uint8Array(S * (S * 4 + 1));
const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const dots = [[46, 36], [46, 64], [46, 92], [82, 36], [82, 64], [82, 92]];
for (let y = 0; y < S; y++) {
  px[y * (S * 4 + 1)] = 0;
  for (let x = 0; x < S; x++) {
    const o = y * (S * 4 + 1) + 1 + x * 4;
    const r = 26, cx = Math.min(Math.max(x, r), S - 1 - r), cy = Math.min(Math.max(y, r), S - 1 - r);
    const inside = Math.hypot(x - cx, y - cy) <= r;
    const dot = [0, 1, 3, 4, 5].some((i) => Math.hypot(x - dots[i][0], y - dots[i][1]) <= 10);
    const [R, G, B] = dot ? [246, 241, 231] : [31, 94, 75];
    px[o] = R; px[o + 1] = G; px[o + 2] = B; px[o + 3] = inside ? 255 : 0;
  }
}
const chunk = (type, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4); Buffer.from(data).copy(b, 8); b.writeUInt32BE(crc(b.subarray(4, 8 + data.length)), 8 + data.length); return b; };
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 6;
fs.writeFileSync(path.join(dir, 'icon128.png'), Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlibSync(px)), chunk('IEND', new Uint8Array())]));

const files = {};
for (const f of fs.readdirSync(dir)) files['sentuh-hi3d-helper/' + f] = new Uint8Array(fs.readFileSync(path.join(dir, f)));
fs.mkdirSync('public/downloads', { recursive: true });
fs.writeFileSync('public/downloads/sentuh-hi3d-helper.zip', zipSync(files));
console.log('public/downloads/sentuh-hi3d-helper.zip', Object.keys(files).length, 'files');
