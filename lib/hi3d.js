// Hi3D Open API client (https://docs.hitem3d.ai/en/api/getting-started/quickstart)
// Auth: Basic(AK:SK) -> accessToken, then Bearer for every call. Keys never leave the server.
import fs from 'node:fs';
import path from 'node:path';
import { env } from './env.js';

const BASE = 'https://api.hitem3d.ai';
let token = null;
let tokenAt = 0;
const TOKEN_TTL = 20 * 60 * 1000; // refresh well before any plausible expiry

export class Hi3DError extends Error {
  constructor(message, code, status = 502) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const FRIENDLY = {
  30010000: 'Your Hi3D account has no credits left. Add credits or claim the hackathon membership at platform.hi3d.ai, or use the built-in local relief.',
  40010000: 'Hi3D rejected the Access Key / Secret Key in .env.',
  10031001: 'The photo is larger than 20 MB.',
  10031005: 'Hi3D only accepts PNG, JPG or WEBP photos.',
  5001001: 'Hi3D could not build a model from this photo (credits were refunded). Try a photo with one clear subject on a plain background.',
};

export function configured() {
  const e = env();
  return Boolean(e.HI3D_ACCESS_KEY && e.HI3D_SECRET_KEY);
}

async function call(url, init = {}, retry = true) {
  let res;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(90_000) });
  } catch (err) {
    throw new Hi3DError('Could not reach Hi3D. Check the internet connection.', 'network');
  }
  let body;
  try { body = await res.json(); } catch { body = null; }
  const code = body?.code;
  if (res.status === 401 || code === 401 || code === 40010001) {
    if (retry && !String(url).includes('/auth/token')) {
      token = null;
      return call(url, { ...init, headers: { ...init.headers, Authorization: 'Bearer ' + (await getToken()) } }, false);
    }
  }
  if (!res.ok || !body || String(code) !== '200') {
    const msg = FRIENDLY[code] || body?.msg || body?.message || `Hi3D error (HTTP ${res.status})`;
    throw new Hi3DError(msg, code ?? res.status, code === 30010000 ? 402 : 502);
  }
  return body.data;
}

export async function getToken() {
  if (token && Date.now() - tokenAt < TOKEN_TTL) return token;
  if (!configured()) throw new Hi3DError('Hi3D keys are missing in .env', 'nokeys', 503);
  const e = env();
  const basic = Buffer.from(`${e.HI3D_ACCESS_KEY}:${e.HI3D_SECRET_KEY}`).toString('base64');
  const data = await call(BASE + '/open-api/v1/auth/token', {
    method: 'POST',
    headers: { Authorization: 'Basic ' + basic, 'Content-Type': 'application/json' },
  });
  token = data.accessToken;
  tokenAt = Date.now();
  return token;
}

async function authed(pathname, init = {}) {
  const t = await getToken();
  return call(BASE + pathname, { ...init, headers: { ...(init.headers || {}), Authorization: 'Bearer ' + t } });
}

export async function balance() {
  const d = await authed('/open-api/v1/balance', { headers: { 'Content-Type': 'application/json' } });
  return Number(d.totalBalance ?? 0);
}

function imageBlob(buf, mime) {
  return new Blob([buf], { type: mime || 'image/png' });
}

/**
 * Relief (bas-relief) from one photo: ideal for touch tiles.
 * Docs: /open-api/v1/depth/create-task. 10 credits.
 */
export async function submitRelief(buf, mime, { widthMm = 50, heightMm = 4, quality = 'pro', removeBg = true } = {}) {
  const fd = new FormData();
  fd.append('image', imageBlob(buf, mime), 'photo.' + (mime?.split('/')[1] || 'png'));
  fd.append('model_type', quality === 'base' ? 'base' : 'pro');
  fd.append('rmbg', removeBg ? '1' : '0');
  fd.append('height_relief', String(Math.min(50, Math.max(0.1, heightMm))));
  fd.append('width', String(Math.round(Math.min(600, Math.max(20, widthMm)))));
  fd.append('sculpmode', '0');
  fd.append('format', '3'); // stl
  const d = await authed('/open-api/v1/depth/create-task', { method: 'POST', body: fd });
  return d.task_id;
}

/**
 * Full 3D figure (geometry only, printing is single colour). Docs: /open-api/v1/submit-task.
 * hi3dv3.0 2048quality geometry = 30 credits.
 */
export async function submitFigure(buf, mime, { model = 'hi3dv3.0', resolution = '2048quality', faces = 200000 } = {}) {
  const fd = new FormData();
  fd.append('images', imageBlob(buf, mime), 'photo.' + (mime?.split('/')[1] || 'png'));
  fd.append('request_type', '1');
  fd.append('model', model);
  fd.append('resolution', resolution);
  fd.append('face', String(faces));
  fd.append('format', '3'); // stl
  const d = await authed('/open-api/v1/submit-task', { method: 'POST', body: fd });
  return d.task_id;
}

export async function queryTask(kind, taskId) {
  const p = kind === 'relief' ? '/open-api/v1/depth/query-task' : '/open-api/v1/query-task';
  return authed(p + '?task_id=' + encodeURIComponent(taskId));
}

/** Downloads a finished result (links expire after an hour) into dir. Returns the file name. */
export async function download(url, dir, base) {
  const res = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!res.ok) throw new Hi3DError('Could not download the model from Hi3D (link may have expired).', 'download');
  const buf = Buffer.from(await res.arrayBuffer());
  let ext = (new URL(url).pathname.split('.').pop() || 'stl').toLowerCase();
  if (!['stl', 'glb', 'obj', '3mf', 'zip'].includes(ext)) ext = sniff(buf);
  const name = `${base}.${ext}`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), buf);
  return name;
}

function sniff(buf) {
  if (buf.slice(0, 4).toString() === 'glTF') return 'glb';
  if (buf[0] === 0x50 && buf[1] === 0x4b) return 'zip';
  if (buf.slice(0, 5).toString() === 'solid' && buf.includes('facet')) return 'stl';
  return 'stl';
}
