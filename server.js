// SENTUH server: serves the web app, keeps API keys server-side and proxies Hi3D + the AI designer.
import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { unzipSync } from 'fflate';
import { env, ROOT } from './lib/env.js';
import * as hi3d from './lib/hi3d.js';
import * as ai from './lib/ai.js';

const DATA = path.join(ROOT, 'data');
const DIRS = { tiles: 'tiles', uploads: 'uploads', models: 'models', audio: 'audio', prints: 'prints', jobs: 'jobs' };
for (const d of Object.values(DIRS)) fs.mkdirSync(path.join(DATA, d), { recursive: true });
// A fresh install (or a web host after a restart) starts with the demo tile from seed/, so the tap page works at once
if (!fs.readdirSync(path.join(DATA, 'tiles')).some((f) => f.endsWith('.json'))) {
  const SEED = path.join(ROOT, 'seed');
  for (const d of ['tiles', 'uploads', 'models', 'audio']) {
    try { for (const f of fs.readdirSync(path.join(SEED, d))) fs.copyFileSync(path.join(SEED, d, f), path.join(DATA, d, f)); } catch {}
  }
}
const dir = (k, ...p) => path.join(DATA, DIRS[k], ...p);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true); // behind a host's HTTPS proxy, links and QR codes must say https
// An old address can send every visitor (and every NFC tag written with it) to the new one
const MOVED_TO = (process.env.REDIRECT_TO || '').replace(/\/+$/, '');
if (/^https:\/\/[\w.-]+$/.test(MOVED_TO)) app.use((req, res) => res.redirect(301, MOVED_TO + req.originalUrl));
app.use(express.json({ limit: '2mb' }));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 40 * 1024 * 1024 } });

const IMG_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/webp': 'webp' };
const newId = (n = 6) => {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from(crypto.randomBytes(n), (b) => abc[b % abc.length]).join('');
};
const safeId = (s) => /^[a-z0-9_-]{3,64}$/i.test(String(s || ''));
const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((err) => {
  const status = err.status || 500;
  if (status >= 500) console.error('[error]', req.method, req.path, err.message);
  res.status(status).json({ error: err.message || 'Something went wrong', code: err.code });
});

/* ---------------- tiles store ---------------- */
function readTile(id) {
  if (!safeId(id)) return null;
  try { return JSON.parse(fs.readFileSync(dir('tiles', id + '.json'), 'utf8')); } catch { return null; }
}
function writeTile(t) {
  t.updatedAt = new Date().toISOString();
  fs.writeFileSync(dir('tiles', t.id + '.json'), JSON.stringify(t, null, 2));
  return t;
}
function listTiles() {
  return fs.readdirSync(dir('tiles')).filter((f) => f.endsWith('.json'))
    .map((f) => readTile(f.slice(0, -5))).filter(Boolean)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}
const EDITABLE = ['subject', 'category', 'title', 'tour', 'facts', 'braille', 'touch_tips', 'approved', 'approvedBy', 'settings', 'model', 'stats', 'defaultLang', 'photo', 'ai'];
// File links in a tile may only point at this server's own files
const FILE_URL = { photo: /^\/files\/uploads\/[\w.-]+$/, model: /^\/files\/models\/[\w.-]+$/ };
function applyEdits(t, body) {
  for (const k of EDITABLE) {
    if (!(k in body)) continue;
    const v = body[k];
    if (k === 'photo' && v != null && !FILE_URL.photo.test(String(v))) continue;
    if (k === 'model' && v != null && (typeof v !== 'object' || (v.url != null && !FILE_URL.model.test(String(v.url))))) continue;
    t[k] = v;
  }
}
// Only mesh files come out of a ZIP, each at most 400 MB unpacked (guards against zip bombs)
const unzipMeshes = (buf) => unzipSync(buf, { filter: (f) => /\.(stl|glb|3mf|obj|fbx)$/i.test(f.name) && f.originalSize < 400 * 1048576 });

/* ---------------- network helpers ---------------- */
function lanIPs() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (/vEthernet|VirtualBox|VMware|WSL|Hyper-V|Loopback|docker|Radmin|Hamachi|ZeroTier|Bluetooth/i.test(name)) continue;
      out.push({ name, address: a.address });
    }
  }
  // Prefer typical Wi-Fi/LAN ranges first
  return out.sort((a, b) => score(b.address) - score(a.address));
  function score(ip) { return ip.startsWith('192.168.') ? 3 : ip.startsWith('10.') ? 2 : ip.startsWith('172.') ? 1 : 0; }
}
function publicBase(req) {
  const e = env();
  const pub = e.PUBLIC_URL || e.RENDER_EXTERNAL_URL;
  if (pub) return pub.replace(/\/+$/, '');
  const host = req.headers.host || '';
  if (host && !/^(localhost|127\.|\[::1\])/.test(host)) return `${req.protocol}://${host}`;
  const ip = lanIPs()[0]?.address;
  return ip ? `http://${ip}:${PORT}` : `http://localhost:${PORT}`;
}

/* ---------------- API ---------------- */
app.get('/api/status', wrap(async (req, res) => {
  const chain = await ai.providers();
  const p = chain[0];
  const out = {
    hi3d: { configured: hi3d.configured(), ok: false, balance: null, error: null },
    ai: p ? { provider: p.label, model: p.model, chain: chain.map((x) => ({ provider: x.label, model: x.model })) } : null,
    base: publicBase(req),
    lan: lanIPs().map((x) => x.address),
    tts: ai.ttsAvailable(),
  };
  if (out.hi3d.configured) {
    try { out.hi3d.balance = await hi3d.balance(); out.hi3d.ok = true; } catch (e) { out.hi3d.error = e.message; }
  }
  res.json(out);
}));

// One or more photos of the subject: field "photo" (main) then any number of "photos"
app.post('/api/describe', upload.fields([{ name: 'photo', maxCount: 1 }, { name: 'photos', maxCount: 12 }]), wrap(async (req, res) => {
  const files = [...(req.files?.photo || []), ...(req.files?.photos || [])].filter((f) => IMG_TYPES[f.mimetype]);
  if (!files.length) throw Object.assign(new Error('No photo uploaded'), { status: 400 });
  if (!(await ai.provider())) throw Object.assign(new Error('No AI key in .env yet. Fill in the description by hand, or add GEMINI_API_KEY.'), { status: 503, code: 'noai' });
  try {
    res.json(await ai.design(files.map((f) => ({ buf: f.buffer, mime: f.mimetype }))));
  } catch (e) {
    throw Object.assign(new Error('The AI designer failed: ' + e.message), { status: 502 });
  }
}));

// Start a Hi3D generation. kind = relief | figure
app.post('/api/models', upload.single('photo'), wrap(async (req, res) => {
  const kind = req.body.kind === 'figure' ? 'figure' : 'relief';
  if (!req.file) throw Object.assign(new Error('No photo uploaded'), { status: 400 });
  if (!IMG_TYPES[req.file.mimetype]) throw Object.assign(new Error('Use a PNG, JPG or WEBP photo'), { status: 400 });
  const opts = req.body || {};
  const taskId = kind === 'relief'
    ? await hi3d.submitRelief(req.file.buffer, req.file.mimetype, { widthMm: Number(opts.widthMm) || 50, heightMm: Number(opts.heightMm) || 4, quality: opts.quality, removeBg: opts.removeBg !== '0' })
    : await hi3d.submitFigure(req.file.buffer, req.file.mimetype, { resolution: opts.resolution || '2048quality' });
  const job = { taskId, kind, createdAt: new Date().toISOString(), state: 'created' };
  fs.writeFileSync(dir('jobs', taskId.replace(/[^\w-]/g, '_') + '.json'), JSON.stringify(job, null, 2));
  res.json(job);
}));

app.get('/api/models/:kind/:taskId', wrap(async (req, res) => {
  const { kind, taskId } = req.params;
  if (!/^[\w-]{4,128}$/.test(taskId)) throw Object.assign(new Error('Bad task id'), { status: 400 });
  const jobFile = dir('jobs', taskId + '.json');
  let job = {};
  try { job = JSON.parse(fs.readFileSync(jobFile, 'utf8')); } catch {}
  if (job.file && fs.existsSync(dir('models', job.file))) return res.json({ ...job, state: 'success', url: '/files/models/' + job.file });
  const d = await hi3d.queryTask(kind === 'figure' ? 'figure' : 'relief', taskId);
  const out = { taskId, kind, state: d.state, credits: d.credits_consumed ?? null, cover: d.cover_url || null };
  if (d.state === 'success' && d.url) {
    let name = await hi3d.download(d.url, dir('models'), 'hi3d-' + taskId);
    name = extractIfZip(name);
    Object.assign(job, out, { file: name, finishedAt: new Date().toISOString() });
    fs.writeFileSync(jobFile, JSON.stringify(job, null, 2));
    out.file = name;
    out.url = '/files/models/' + name;
  }
  res.json(out);
}));

function extractIfZip(name) {
  if (!name.endsWith('.zip')) return name;
  const files = unzipMeshes(new Uint8Array(fs.readFileSync(dir('models', name))));
  const pick = Object.keys(files).find((f) => /\.stl$/i.test(f)) || Object.keys(files).find((f) => /\.(glb|obj|3mf)$/i.test(f));
  if (!pick) return name;
  const out = name.replace(/\.zip$/, '.' + pick.split('.').pop().toLowerCase());
  fs.writeFileSync(dir('models', out), files[pick]);
  return out;
}

// Bring your own mesh (e.g. downloaded from the Hi3D website or Hi3D Agent). A ZIP is unpacked.
const MESH_EXT = ['stl', 'glb', 'gltf', 'obj', 'fbx', '3mf'];
const uploadMesh = multer({ storage: multer.memoryStorage(), limits: { fileSize: 300 * 1024 * 1024 } });
app.post('/api/models/upload', uploadMesh.single('mesh'), wrap(async (req, res) => {
  if (!req.file) throw Object.assign(new Error('No file'), { status: 400 });
  const ext = (req.file.originalname.split('.').pop() || '').toLowerCase();
  const base = `upload-${Date.now()}-${newId(4)}`;
  let name;
  if (ext === 'zip') {
    const files = unzipMeshes(new Uint8Array(req.file.buffer));
    const names = Object.keys(files).filter((f) => !/(^|\/)(__MACOSX|\.)/.test(f));
    const pick = ['stl', 'glb', '3mf', 'obj', 'fbx'].map((x) => names.find((f) => f.toLowerCase().endsWith('.' + x))).find(Boolean);
    if (!pick) throw Object.assign(new Error('The ZIP has no STL, GLB, OBJ, FBX or 3MF inside'), { status: 400 });
    name = `${base}.${pick.split('.').pop().toLowerCase()}`;
    fs.writeFileSync(dir('models', name), files[pick]);
  } else {
    if (!MESH_EXT.includes(ext)) throw Object.assign(new Error('Upload an STL, GLB, OBJ, FBX, 3MF or ZIP file'), { status: 400 });
    name = `${base}.${ext}`;
    fs.writeFileSync(dir('models', name), req.file.buffer);
  }
  res.json({ state: 'success', kind: 'upload', file: name, url: '/files/models/' + name, original: req.file.originalname });
}));

app.get('/api/tiles', (req, res) => res.json(listTiles().map((t) => ({
  id: t.id, subject: t.subject, title: t.title, photo: t.photo, createdAt: t.createdAt, approved: t.approved, taps: t.taps?.total || 0, printed: (t.prints || []).length,
}))));

app.get('/api/tiles/:id', (req, res) => {
  const t = readTile(req.params.id);
  if (!t) return res.status(404).json({ error: 'Tile not found' });
  res.json(t);
});

app.post('/api/tiles', upload.fields([{ name: 'photo', maxCount: 1 }, { name: 'extra', maxCount: 24 }]), wrap(async (req, res) => {
  req.file = req.files?.photo?.[0];
  let body = {};
  try { body = JSON.parse(req.body.data || '{}'); } catch {}
  let id = newId();
  while (readTile(id)) id = newId();
  const t = { id, createdAt: new Date().toISOString(), taps: { total: 0, byLang: {} }, prints: [], audio: {} };
  applyEdits(t, body);
  if (req.file && IMG_TYPES[req.file.mimetype]) {
    const name = `${id}.${IMG_TYPES[req.file.mimetype]}`;
    fs.writeFileSync(dir('uploads', name), req.file.buffer);
    t.photo = '/files/uploads/' + name;
  }
  t.photos = (req.files?.extra || []).filter((f) => IMG_TYPES[f.mimetype]).map((f, i) => {
    const name = `${id}-x${i}.${IMG_TYPES[f.mimetype]}`;
    fs.writeFileSync(dir('uploads', name), f.buffer);
    return '/files/uploads/' + name;
  });
  res.json(writeTile(t));
}));

// Replace a tile's photos: "photo" = the main photo (optional), "extra" = the other views (any number)
app.post('/api/tiles/:id/photos', upload.fields([{ name: 'photo', maxCount: 1 }, { name: 'extra', maxCount: 24 }]), wrap(async (req, res) => {
  const t = readTile(req.params.id);
  if (!t) return res.status(404).json({ error: 'Tile not found' });
  const stamp = Date.now();
  const save = (f, i) => {
    const name = `${t.id}-${stamp}-${i}.${IMG_TYPES[f.mimetype]}`;
    fs.writeFileSync(dir('uploads', name), f.buffer);
    return '/files/uploads/' + name;
  };
  const main = (req.files?.photo || []).filter((f) => IMG_TYPES[f.mimetype]);
  if (main.length) t.photo = save(main[0], 'main');
  t.photos = (req.files?.extra || []).filter((f) => IMG_TYPES[f.mimetype]).map((f, i) => save(f, i));
  res.json(writeTile(t));
}));

app.put('/api/tiles/:id', wrap(async (req, res) => {
  const t = readTile(req.params.id);
  if (!t) return res.status(404).json({ error: 'Tile not found' });
  applyEdits(t, req.body || {});
  res.json(writeTile(t));
}));

app.delete('/api/tiles/:id', wrap(async (req, res) => {
  const t = readTile(req.params.id);
  if (!t) return res.status(404).json({ error: 'Tile not found' });
  // Soft delete: move out of the library so nothing is lost by accident
  fs.mkdirSync(dir('tiles', '_deleted'), { recursive: true });
  fs.renameSync(dir('tiles', t.id + '.json'), dir('tiles', '_deleted', t.id + '.json'));
  res.json({ ok: true });
}));

// Teacher-recorded narration per language
app.post('/api/tiles/:id/audio/:lang', upload.single('audio'), wrap(async (req, res) => {
  const t = readTile(req.params.id);
  const lang = req.params.lang;
  if (!t || !ai.LANGS.includes(lang)) return res.status(404).json({ error: 'Not found' });
  if (!req.file) throw Object.assign(new Error('No audio'), { status: 400 });
  const ext = /ogg/.test(req.file.mimetype) ? 'ogg' : /mp4|aac|m4a/.test(req.file.mimetype) ? 'm4a' : 'webm';
  const name = `${t.id}-${lang}-${Date.now()}.${ext}`;
  fs.writeFileSync(dir('audio', name), req.file.buffer);
  t.audio = { ...(t.audio || {}), [lang]: '/files/audio/' + name };
  res.json(writeTile(t));
}));
app.delete('/api/tiles/:id/audio/:lang', wrap(async (req, res) => {
  const t = readTile(req.params.id);
  if (!t) return res.status(404).json({ error: 'Not found' });
  if (t.audio) delete t.audio[req.params.lang];
  res.json(writeTile(t));
}));

// Natural AI voices for the tour and facts in every language (Gemini TTS), stored as WAV files
app.post('/api/tiles/:id/voices', wrap(async (req, res) => {
  const t = readTile(req.params.id);
  if (!t) return res.status(404).json({ error: 'Not found' });
  if (!ai.ttsAvailable()) throw Object.assign(new Error('Add GEMINI_API_KEY to .env for natural voices. Phones will use their built-in voice meanwhile.'), { status: 503 });
  const langs = (Array.isArray(req.body?.langs) ? req.body.langs : ai.LANGS).filter((l) => ai.LANGS.includes(l));
  const jobs = [];
  for (const l of langs) {
    if (t.tour?.[l]) jobs.push({ key: l, text: t.tour[l] });
    const facts = (t.facts?.[l] || []).filter(Boolean);
    if (facts.length) jobs.push({ key: l + '-facts', text: facts.join(' ') });
  }
  const voice = { ...(t.voice || {}) };
  const errors = [];
  let i = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (i < jobs.length) {
      const j = jobs[i++];
      try {
        const wav = await ai.speak(j.text, j.key.slice(0, 2));
        const name = `${t.id}-ai-${j.key}-${Date.now()}.wav`;
        fs.writeFileSync(dir('audio', name), wav);
        voice[j.key] = { url: '/files/audio/' + name, text: j.text };
      } catch (e) { errors.push(`${j.key}: ${e.message}`); }
    }
  }));
  const fresh = readTile(t.id) || t;
  fresh.voice = voice;
  writeTile(fresh);
  res.json({ tile: fresh, errors });
}));

// Keep a copy of every print file that left the studio
app.post('/api/tiles/:id/prints', upload.single('file'), wrap(async (req, res) => {
  const t = readTile(req.params.id);
  if (!t) return res.status(404).json({ error: 'Not found' });
  if (!req.file) throw Object.assign(new Error('No file'), { status: 400 });
  const ext0 = (req.file.originalname.split('.').pop() || '').toLowerCase();
  const ext = ext0 === '3mf' ? '3mf' : 'stl'; // print files only
  const name = `${t.id}-${Date.now()}.${ext}`;
  fs.writeFileSync(dir('prints', name), req.file.buffer);
  let meta = {};
  try { meta = JSON.parse(req.body.meta || '{}'); } catch {}
  t.prints = [...(t.prints || []), { file: name, at: new Date().toISOString(), ...meta }];
  res.json(writeTile(t));
}));

// Count every tap so teachers can see which tiles get used
app.post('/api/tiles/:id/tap', wrap(async (req, res) => {
  const t = readTile(req.params.id);
  if (!t) return res.status(404).json({ error: 'Not found' });
  const lang = ai.LANGS.includes(req.body?.lang) ? req.body.lang : 'ms';
  const kind = req.body?.kind === 'listen' ? 'listens' : 'total';
  t.taps = t.taps || { total: 0, byLang: {}, listens: 0 };
  t.taps[kind] = (t.taps[kind] || 0) + 1;
  if (kind === 'listens') t.taps.byLang[lang] = (t.taps.byLang[lang] || 0) + 1;
  t.taps.last = new Date().toISOString();
  writeTile(t);
  res.json({ ok: true, taps: t.taps });
}));

app.post('/api/ask', wrap(async (req, res) => {
  const t = readTile(req.body?.id);
  const q = String(req.body?.q || '').slice(0, 500);
  const lang = ai.LANGS.includes(req.body?.lang) ? req.body.lang : 'ms';
  if (!t || !q) return res.status(400).json({ error: 'Missing tile or question' });
  let answer = null;
  try { answer = await ai.ask(t, q, lang); } catch (e) { console.error('[ask]', e.message); }
  res.json({ answer, ai: Boolean(answer) });
}));

// Spoken question: the phone records WAV, Gemini transcribes and answers in the chosen language
app.post('/api/ask-audio', upload.single('audio'), wrap(async (req, res) => {
  const t = readTile(req.body?.id);
  const lang = ai.LANGS.includes(req.body?.lang) ? req.body.lang : 'ms';
  if (!t || !req.file) return res.status(400).json({ error: 'Missing tile or audio' });
  if (!ai.ttsAvailable()) return res.status(503).json({ error: 'Spoken questions need GEMINI_API_KEY in .env', code: 'noai' });
  const mime = (req.file.mimetype || 'audio/wav').split(';')[0];
  const r = await ai.askAudio(t, req.file.buffer, mime, lang);
  res.json(r || { question: '', answer: '' });
}));

// Speak a short text (answers to questions) when the phone has no voice for that language
const ttsCache = new Map();
app.post('/api/tts', wrap(async (req, res) => {
  const text = String(req.body?.text || '').slice(0, 600);
  const lang = ai.LANGS.includes(req.body?.lang) ? req.body.lang : 'ms';
  if (!text) return res.status(400).end();
  if (!ai.ttsAvailable()) return res.status(503).json({ error: 'No voice service' });
  const key = lang + ':' + text;
  let wav = ttsCache.get(key);
  if (!wav) {
    wav = await ai.speak(text, lang);
    ttsCache.set(key, wav);
    if (ttsCache.size > 60) ttsCache.delete(ttsCache.keys().next().value);
  }
  res.type('audio/wav').send(wav);
}));

app.get('/api/qr', wrap(async (req, res) => {
  const d = String(req.query.d || '').slice(0, 300);
  if (!d) return res.status(400).end();
  const svg = await QRCode.toString(d, { type: 'svg', margin: 0, errorCorrectionLevel: 'M', color: { dark: '#1d2a2b', light: '#0000' } });
  res.type('image/svg+xml').send(svg);
}));

/* ---------------- static ---------------- */
const nm = (p) => path.join(ROOT, 'node_modules', p);
app.use('/vendor/three', express.static(nm('three'), { maxAge: '7d' }));
app.use('/vendor/fflate', express.static(nm('fflate'), { maxAge: '7d' }));
app.use('/fonts/fraunces', express.static(nm('@fontsource-variable/fraunces'), { maxAge: '30d' }));
app.use('/fonts/atkinson', express.static(nm('@fontsource/atkinson-hyperlegible'), { maxAge: '30d' }));
for (const sub of ['uploads', 'models', 'audio', 'prints']) {
  app.use('/files/' + sub, express.static(dir(sub), {
    setHeaders: (res) => { res.setHeader('X-Content-Type-Options', 'nosniff'); if (sub === 'prints') res.setHeader('Content-Disposition', 'attachment'); },
  }));
}
app.get('/studio', (req, res) => res.set('Cache-Control', 'no-cache').sendFile(path.join(ROOT, 'public', 'studio.html')));
app.get('/t/:id', (req, res) => res.sendFile(path.join(ROOT, 'public', 'tap.html')));
app.use(express.static(path.join(ROOT, 'public'), { extensions: ['html'], setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));
app.use((req, res) => res.status(404).sendFile(path.join(ROOT, 'public', 'index.html')));

const PORT = Number(env().PORT) || 3000;
app.listen(PORT, '0.0.0.0', async () => {
  const ips = lanIPs();
  console.log('\n  SENTUH is running\n');
  console.log(`  Studio on this laptop:  http://localhost:${PORT}/studio`);
  for (const ip of ips) console.log(`  Phones on same Wi-Fi:   http://${ip.address}:${PORT}   (${ip.name})`);
  console.log(`\n  Hi3D keys: ${hi3d.configured() ? 'loaded from .env' : 'MISSING in .env'}`);
  const chain = await ai.providers();
  console.log(`  AI (tried in order): ${chain.length ? chain.map((p) => p.label + ' / ' + p.model).join('  ->  ') : 'none yet (manual form mode)'}\n`);
});
