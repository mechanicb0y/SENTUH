import { mountPins } from './pins.js';
import { createViewer, FILAMENT_COLORS } from './viewer.js';
import { buildTile, DEFAULTS, loadMesh, autoOrient, estimate, PRINTERS, toSTL, to3MF, buildCalibrationStrip } from './tile3d.js';
import { reliefFromPhoto, heightfieldGeometry } from './relief.js';
import { toCells, toUnicode, cellsPerLine } from './braille.js';
import { speak, stop as stopSpeech, spokenSeconds, LANGS } from './speech.js';
import { SAMPLES } from './samples.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const LANG_KEYS = ['ms', 'en', 'zh', 'ta'];
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('sentuh.' + k)) ?? d; } catch { return d; } },
  set(k, v) { localStorage.setItem('sentuh.' + k, JSON.stringify(v)); },
};

mountPins($('#pins'), { words: [], intensity: 0.6, spacing: 28 });

/* ------------------------------------------------------------------ state */
const blankWords = () => ({
  subject: '', category: '', touch_tips: '',
  braille: { lang: 'ms', text: '' },
  braille_title: { ms: '', en: '' },
  title: { ms: '', en: '', zh: '', ta: '' },
  tour: { ms: '', en: '', zh: '', ta: '' },
  facts: { ms: ['', '', ''], en: ['', '', ''], zh: ['', '', ''], ta: ['', '', ''] },
  approved: false, approvedBy: store.get('teacher', ''),
});

const state = {
  id: null,
  photo: null,        // main photo { blob, url, name, serverUrl } (= photos[0])
  photos: [],         // every photo of the subject, main first
  photosDirty: false,
  words: blankWords(),
  lang: 'ms',
  models: [],         // { key, kind, label, url, ext, geometry, baseRot, params, meta }
  modelIndex: -1,
  settings: { ...DEFAULTS },
  userHeight: false,
  print: { printer: 'a1mini', infill: 0.15, price: 45, ...store.get('print', {}) },
  color: store.get('color', 'bone'),
  status: null,
  audio: {}, voice: {},
  dirty: false,
  tile: null,
  step: 'photo',
};

/* ------------------------------------------------------------------ helpers */
const OFFLINE_MSG = () => `Cannot reach the SENTUH server at ${location.host}. Check the server window is still running. If you opened SENTUH through an https tunnel link, the tunnel may have stopped: open http://localhost:3000/studio on the laptop, or run tunnel.bat again.`;
async function api(path, opts = {}) {
  let res;
  try { res = await fetch(path, opts); } catch { const e = new Error(OFFLINE_MSG()); e.offline = true; throw e; }
  let body = null;
  try { body = await res.json(); } catch {}
  if (!res.ok) { const e = new Error(body?.error || `Request failed (${res.status})`); e.status = res.status; e.code = body?.code; throw e; }
  return body;
}

function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.innerHTML = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => { el.style.transition = 'opacity .4s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 400); }, type === 'err' ? 7000 : 4200);
}
/** A toast that stays until closed, with text that can change (for progress). */
function toastSticky(msg) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = msg;
  $('#toasts').appendChild(el);
  return { set: (m) => { el.innerHTML = m; }, close: () => { el.style.transition = 'opacity .3s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 300); } };
}
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const fmtTime = (s) => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); return h ? `${h} h ${m} min` : `${m} min`; };
const slug = (s) => String(s || 'tile').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'tile';

function setPressed(group, btn) { $$('button', group).forEach((b) => b.setAttribute('aria-pressed', String(b === btn))); }

/** Converts any picked image (incl. SVG, huge phone photos) into a JPEG/PNG under 2048 px, as Hi3D wants. */
async function normaliseImage(src, name = 'photo') {
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Could not read that image')); i.src = src; });
  const max = 2048;
  const k = Math.min(1, max / Math.max(img.naturalWidth || 1024, img.naturalHeight || 1024));
  const w = Math.round((img.naturalWidth || 1024) * k), h = Math.round((img.naturalHeight || 1024) * k);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
  g.drawImage(img, 0, 0, w, h);
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
  return { blob, url: URL.createObjectURL(blob), name };
}

/* ------------------------------------------------------------------ status */
async function loadStatus() {
  try {
    const s = await api('/api/status');
    state.status = s;
    const h = $('#st-hi3d');
    // Without API keys or credits the Hi3D website is the way in (step 3 opens it), so say that instead of an error
    if (!s.hi3d.configured || !s.hi3d.ok) { h.className = 'chip warn'; h.innerHTML = '<span class="dot"></span>Hi3D · website'; h.title = 'Models are made on the Hi3D website in step 3'; }
    else { h.className = 'chip ' + (s.hi3d.balance > 0 ? 'ok' : 'warn'); h.innerHTML = `<span class="dot"></span>Hi3D · <span class="num">${s.hi3d.balance}</span> credits`; }
    const a = $('#st-ai');
    if (s.ai) { a.className = 'chip ok'; a.innerHTML = `<span class="dot"></span>AI · ${esc(s.ai.provider)}`; a.title = (s.ai.chain || [s.ai]).map((x) => x.provider + " · " + x.model).join("  →  "); }
    else { a.className = 'chip warn'; a.innerHTML = '<span class="dot"></span>AI · manual'; }
    renderAiBar();
    renderCreditLine();
  } catch {
    $('#st-hi3d').className = 'chip err';
    $('#st-hi3d').textContent = 'Server offline';
  }
}

/* ------------------------------------------------------------------ steps */
const ORDER = ['photo', 'words', 'shape', 'tile', 'print'];
function go(step, { scroll = true } = {}) {
  state.step = step;
  $$('.step').forEach((s) => { s.hidden = s.dataset.step !== step; });
  const idx = ORDER.indexOf(step);
  $$('#steps button').forEach((b) => {
    const i = ORDER.indexOf(b.dataset.go);
    if (b.dataset.go === step) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
    b.classList.toggle('done', i < idx || isDone(b.dataset.go));
  });
  if (step === 'words') { renderLang(); renderBraillePreview(); }
  if (step === 'print') renderPrint();
  if (scroll) {
    const panel = $('.panel');
    const top = panel.getBoundingClientRect().top + scrollY - 70;
    if (innerWidth <= 980 || scrollY > top) scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }
}
function isDone(step) {
  if (step === 'photo') return Boolean(state.photo);
  if (step === 'words') return Boolean(state.words.approved);
  if (step === 'shape') return state.modelIndex >= 0;
  return false;
}
$('#steps').addEventListener('click', (e) => { const b = e.target.closest('button[data-go]'); if (b) go(b.dataset.go); });
document.addEventListener('click', (e) => { const b = e.target.closest('[data-next]'); if (b) go(b.dataset.next); });

/* ------------------------------------------------------------------ 1. photo */
// Any number of photos. state.photos[0] is the MAIN photo: it shapes the relief, goes to Hi3D and is the
// tile's cover. Every photo goes to the AI designer so it understands the subject from all sides.
function showMain() {
  const p = state.photo;
  $('#drop-img').hidden = !p; $('#drop-empty').hidden = Boolean(p);
  $('#drop-badge').hidden = !p || state.photos.length < 2;
  $('#photo-next').disabled = !p;
  $('#btn-add-photos').hidden = !p;
  if (p) {
    $('#drop-img').src = p.url;
    $('#vp-photo-img').src = p.url; $('#vp-photo').hidden = false; $('#vp-hint').hidden = true;
  }
  renderThumbs();
}
function renderThumbs() {
  const n = state.photos.length;
  $('#thumbs').hidden = n === 0;
  if (!n) return;
  $('#thumb-list').innerHTML = state.photos.map((p, i) => `
    <div class="thumb${i === 0 ? ' main' : ''}" role="listitem">
      <button type="button" class="thumb-pick" data-i="${i}" aria-label="${i === 0 ? 'Main photo' : `Use photo ${i + 1} as the main photo`}" style="all:unset;display:block;width:100%;height:100%;cursor:pointer"><img src="${p.url}" alt=""></button>
      ${i === 0 ? '<span class="tag">Main</span>' : ''}
      <button type="button" class="x" data-x="${i}" aria-label="Remove photo ${i + 1}" title="Remove">×</button>
    </div>`).join('') + `
    <label class="thumb-add" for="file" title="Add more photos">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>Add
    </label>`;
  $('#thumbs-note').textContent = n === 1
    ? 'Add more views of the same subject and the AI will use them all.'
    : `${n} photos. The AI reads all of them. Tap a photo to make it the main one (it shapes the relief).`;
}
$('#thumb-list').addEventListener('click', (e) => {
  const x = e.target.closest('[data-x]');
  if (x) return removePhoto(+x.dataset.x);
  const b = e.target.closest('[data-i]');
  if (b && +b.dataset.i > 0) makeMain(+b.dataset.i);
});

/** Start a fresh tile from the main photo (first photos picked, or a sample). */
function freshStart(sampleKey) {
  state.models = []; state.modelIndex = -1; renderModels();
  if (sampleKey && SAMPLES[sampleKey]) applyWords(SAMPLES[sampleKey], { source: 'sample' });
  else if (state.status?.ai) runAI();
  // Instant preview: a quick local relief while Hi3D works
  makeLocal({ quiet: true });
  go('words', { scroll: innerWidth > 980 });
}

/** items = [{ src, name }] */
async function addPhotos(items, sampleKey) {
  const wasEmpty = !state.photo;
  const added = [];
  for (const it of items) {
    try { added.push(await normaliseImage(it.src, it.name)); } catch (e) { toast(esc(e.message), 'err'); }
  }
  if (!added.length) return;
  if (sampleKey) state.photos = [];           // a sample always starts over
  state.photos.push(...added);
  state.photo = state.photos[0];
  state.dirty = true; state.photosDirty = true;
  showMain();
  if (wasEmpty || sampleKey) return freshStart(sampleKey);
  toast(added.length === 1 ? 'Photo added.' : `${added.length} photos added.` + (state.status?.ai ? ' Press <b>Write it again</b> in step 2 so the AI uses all of them.' : ''));
  renderAiButton();
}
function makeMain(i) {
  const [p] = state.photos.splice(i, 1);
  state.photos.unshift(p);
  state.photo = p; state.dirty = true; state.photosDirty = true;
  showMain();
  // The local relief follows the main photo; Hi3D or uploaded models stay as they are
  makeLocal({ quiet: true });
  toast('Main photo changed. The quick relief now uses it.');
}
function removePhoto(i) {
  const [gone] = state.photos.splice(i, 1);
  if (gone?.url?.startsWith('blob:')) setTimeout(() => URL.revokeObjectURL(gone.url), 2000);
  state.photo = state.photos[0] || null;
  state.dirty = true; state.photosDirty = true;
  showMain();
  if (i === 0 && state.photo) makeLocal({ quiet: true });
  renderAiButton();
}
const MAX_PHOTO = 25 * 1024 * 1024;
function pickFiles(list) {
  const files = [...(list || [])].filter((f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|svg|heic)$/i.test(f.name));
  const big = files.filter((f) => f.size > MAX_PHOTO);
  if (big.length) toast(`${big.length === 1 ? big[0].name + ' is' : big.length + ' photos are'} over 25 MB and ${big.length === 1 ? 'was' : 'were'} skipped.`, 'err');
  const ok = files.filter((f) => f.size <= MAX_PHOTO);
  if (ok.length) addPhotos(ok.map((f) => ({ src: URL.createObjectURL(f), name: f.name.replace(/\.[^.]+$/, '') })));
}
const drop = $('#drop');
const onPick = (input) => input.addEventListener('change', () => { pickFiles(input.files); input.value = ''; });
onPick($('#file')); onPick($('#cam'));
['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', (e) => pickFiles(e.dataTransfer.files));
$$('.sample').forEach((b) => b.addEventListener('click', () => addPhotos([{ src: b.dataset.sample, name: b.dataset.name }], b.dataset.name)));
// Paste photos from the clipboard
addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.files || [])].filter((x) => x.type.startsWith('image/'));
  if (files.length && !e.target.closest?.('input, textarea')) pickFiles(files);
});

/* ------------------------------------------------------------------ 2. words */
function renderAiBar() {
  const s = state.status;
  if (s?.ai) {
    $('#ai-title').textContent = `AI designer · ${s.ai.provider}`;
    $('#btn-ai').disabled = false;
  } else {
    $('#ai-title').textContent = 'AI designer is not connected';
    $('#ai-sub').innerHTML = 'Write the words below by hand, or add a <code>GEMINI_API_KEY</code> to <code>.env</code>. Everything else still works.';
    $('#btn-ai').disabled = true;
  }
}

let aiBusy = false;
async function runAI() {
  if (!state.photo || aiBusy) return;
  aiBusy = true;
  const bar = $('#ai-bar');
  bar.classList.add('busy');
  const n = state.photos.length;
  $('#btn-ai span').textContent = n > 1 ? `Looking at ${n} photos` : 'Looking at the photo';
  try {
    const fd = new FormData();
    fd.append('photo', state.photo.blob, 'photo.jpg');
    state.photos.slice(1, 12).forEach((p, i) => fd.append('photos', p.blob, `view-${i + 1}.jpg`));
    const d = await api('/api/describe', { method: 'POST', body: fd });
    applyWords(d, { source: 'ai' });
    toast(`<b>${esc(d.subject)}</b>: drafted in four languages. Please check before approving.`);
  } catch (e) {
    toast(esc(e.message), 'err');
  } finally {
    aiBusy = false;
    bar.classList.remove('busy');
    state.aiRan = true;
    renderAiButton();
  }
}
function renderAiButton() {
  if (aiBusy) return;
  const n = state.photos.length;
  $('#btn-ai span').textContent = (state.aiRan ? 'Write it again' : 'Write it for me') + (n > 1 ? ` (${n} photos)` : '');
}
$('#btn-ai').addEventListener('click', runAI);

function applyWords(d) {
  const w = state.words;
  w.subject = d.subject || w.subject;
  w.category = d.category || '';
  w.touch_tips = d.touch_tips || '';
  w.braille_title = { ...w.braille_title, ...(d.braille_title || {}) };
  for (const l of LANG_KEYS) {
    if (d.title?.[l]) w.title[l] = d.title[l];
    if (d.tour?.[l]) w.tour[l] = d.tour[l];
    if (d.facts?.[l]) w.facts[l] = [0, 1, 2].map((i) => d.facts[l][i] || '');
  }
  const bl = w.braille.lang;
  w.braille.text = w.braille_title[bl] || (w.title[bl] || '').toLowerCase();
  w.approved = false;
  $('#approved').checked = false;
  state.dirty = true;
  $('#subject').value = w.subject;
  const tips = $('#touch-tips');
  tips.hidden = !w.touch_tips;
  tips.textContent = w.touch_tips ? 'Touch tip: ' + w.touch_tips : '';
  $('#braille-text').value = w.braille.text;
  renderLang(); renderBraillePreview(); renderTabsTicks(); scheduleBuild();
}

$('#subject').addEventListener('input', (e) => { state.words.subject = e.target.value; state.dirty = true; });
$('#braille-text').addEventListener('input', (e) => { state.words.braille.text = e.target.value; state.words.braille_title[state.words.braille.lang] = e.target.value; state.dirty = true; renderBraillePreview(); scheduleBuild(); });
$('#braille-lang').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  setPressed($('#braille-lang'), b);
  const w = state.words;
  w.braille.lang = b.dataset.v;
  w.braille.text = w.braille_title[w.braille.lang] || (w.title[w.braille.lang] || '').toLowerCase();
  $('#braille-text').value = w.braille.text;
  renderBraillePreview(); scheduleBuild();
});

function capacity() {
  const s = state.settings;
  return { perLine: cellsPerLine(s.width - 2 * s.margin), lines: s.maxLines };
}
function renderCells(host, cells, cap) {
  host.innerHTML = '';
  const total = cap.perLine * cap.lines;
  const n = Math.max(cells.length, total);
  for (let i = 0; i < n; i++) {
    const c = cells[i];
    const el = document.createElement('i');
    if (i < total && i > 0 && i % cap.perLine === 0 && host.id === 'cell-meter') host.appendChild(Object.assign(document.createElement('i'), { className: 'line-break' }));
    if (c) el.className = i >= total ? 'over' : c.label === ' ' ? 'sp' : 'on';
    host.appendChild(el);
  }
}
function renderBraillePreview() {
  const { cells, dropped } = toCells(state.words.braille.text, { capitals: state.settings.capitals });
  const cap = capacity();
  $('#brl-uni').textContent = toUnicode(cells);
  $('#brl-count').textContent = `${cells.length} / ${cap.perLine} cells per line`;
  renderCells($('#cellbar'), cells, { perLine: cap.perLine, lines: 1 });
  const warn = $('#brl-warn');
  const msgs = [];
  if (dropped.length) msgs.push(`Not in Braille here: ${dropped.map((c) => `“${esc(c)}”`).join(' ')}. Use Latin letters (BM or English).`);
  if (cells.length > cap.perLine && cells.length <= cap.perLine * cap.lines) msgs.push('Wraps onto a second Braille line. One line is easier to find.');
  if (cells.length > cap.perLine * cap.lines) msgs.push('Too long for this tile. Shorten the title or make the tile wider.');
  warn.hidden = !msgs.length;
  warn.className = 'hint warn';
  warn.innerHTML = msgs.join(' ');
}

function renderTabsTicks() {
  $$('#lang-tabs button').forEach((b) => {
    const l = b.dataset.lang;
    const ok = state.words.title[l] && state.words.tour[l];
    b.querySelector('.tick')?.remove();
    if (ok) b.insertAdjacentHTML('beforeend', '<span class="tick" aria-label="filled"></span>');
  });
}
function renderLang() {
  const l = state.lang, w = state.words;
  $$('#lang-tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.lang === l)));
  const pane = $('#lang-pane');
  pane.lang = l === 'zh' ? 'zh-Hans' : l;
  $('#w-title').value = w.title[l] || '';
  $('#w-tour').value = w.tour[l] || '';
  $$('.fact').forEach((f) => { f.value = w.facts[l][+f.dataset.i] || ''; });
  renderTourCount();
  renderRecState();
}
function renderTourCount() {
  const l = state.lang;
  const s = spokenSeconds(state.words.tour[l], l);
  const el = $('#tour-count');
  el.textContent = s.units ? `${s.units} ${s.unit} · about ${s.seconds} s spoken` : 'aim for about 30 s';
  el.classList.toggle('over', s.seconds > 45);
}
$('#lang-tabs').addEventListener('click', (e) => { const b = e.target.closest('button[data-lang]'); if (b) { stopSpeech(); state.lang = b.dataset.lang; renderLang(); } });
$('#w-title').addEventListener('input', (e) => { state.words.title[state.lang] = e.target.value; state.dirty = true; renderTabsTicks(); });
$('#w-tour').addEventListener('input', (e) => { state.words.tour[state.lang] = e.target.value; state.dirty = true; renderTourCount(); renderTabsTicks(); });
$$('.fact').forEach((f) => f.addEventListener('input', () => { state.words.facts[state.lang][+f.dataset.i] = f.value; state.dirty = true; }));
$('#approved').addEventListener('change', (e) => { state.words.approved = e.target.checked; state.dirty = true; go(state.step, { scroll: false }); });
$('#approved-by').value = state.words.approvedBy;
$('#approved-by').addEventListener('input', (e) => { state.words.approvedBy = e.target.value; store.set('teacher', e.target.value); });

let speaking = false;
$('#btn-listen').addEventListener('click', async () => {
  const b = $('#btn-listen');
  if (speaking) { stopSpeech(); return; }
  const text = state.words.tour[state.lang];
  if (!text) return toast('Write the tour first.');
  speaking = true; b.querySelector('span').textContent = 'Stop';
  const ok = await speak(text, state.lang);
  speaking = false; b.querySelector('span').textContent = 'Listen';
  if (!ok && !window.speechSynthesis) toast('This browser cannot speak. Try Chrome or Edge.');
});

/* voice recording by the teacher */
let rec = null, recChunks = [];
function renderRecState() {
  const el = $('#rec-state');
  const a = state.audio?.[state.lang];
  el.className = 'rec-state small' + (a ? ' has' : '');
  el.innerHTML = a ? `Your recording is used for ${LANGS[state.lang].short}. <a href="${a}" target="_blank">Play</a> · <a href="#" id="rec-del">Remove</a>` : '';
  $('#rec-del')?.addEventListener('click', async (e) => {
    e.preventDefault();
    const t = await api(`/api/tiles/${state.id}/audio/${state.lang}`, { method: 'DELETE' });
    state.audio = t.audio || {}; renderRecState();
  });
}
$('#btn-record').addEventListener('click', async () => {
  const b = $('#btn-record');
  if (rec && rec.state === 'recording') { rec.stop(); return; }
  if (!navigator.mediaDevices?.getUserMedia) return toast('Recording needs a microphone and a secure page (use localhost on this laptop).', 'err');
  try {
    if (!state.id) await saveTile({ quiet: true });
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    recChunks = [];
    rec = new MediaRecorder(stream);
    rec.ondataavailable = (e) => e.data.size && recChunks.push(e.data);
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      b.classList.remove('rec'); b.querySelector('span').textContent = 'Record my voice';
      const blob = new Blob(recChunks, { type: rec.mimeType || 'audio/webm' });
      if (blob.size < 2000) return toast('That recording was empty.');
      const fd = new FormData();
      fd.append('audio', blob, 'voice.webm');
      const t = await api(`/api/tiles/${state.id}/audio/${state.lang}`, { method: 'POST', body: fd });
      state.audio = t.audio || {};
      renderRecState();
      toast(`Saved your ${LANGS[state.lang].label} recording.`);
    };
    rec.start();
    b.classList.add('rec'); b.querySelector('span').textContent = 'Stop recording';
    $('#rec-state').textContent = 'Recording… read the tour aloud.';
  } catch (e) { toast('Microphone not available: ' + esc(e.message), 'err'); }
});

/* ------------------------------------------------------------------ 3. shape */
function currentSource() { return $('input[name="src"]:checked').value; }
$('#sources').addEventListener('change', () => {
  const s = currentSource();
  $$('.src-panel').forEach((p) => { p.hidden = !p.dataset.src.split(' ').includes(s); });
  $('#btn-generate span').textContent = s === 'figure' ? 'Generate 3D figure with Hi3D' : 'Generate relief with Hi3D';
  renderCreditLine();
  if (s === 'local') refreshLocalPreview();
});
function renderCreditLine() {
  const el = $('#credit-line');
  const s = state.status?.hi3d;
  const need = currentSource() === 'figure' ? 30 : 10;
  // When the API cannot generate, the upload from the Hi3D website becomes the main button
  const blocked = Boolean(s) && (!s.configured || !s.ok || s.balance < need);
  $('#btn-generate').classList.toggle('primary', !blocked);
  $('#btn-upload-alt').classList.toggle('primary', blocked);
  if (!s) { el.textContent = ''; return; }
  if (!s.configured || !s.ok) { el.className = 'credit-line small warn'; el.textContent = 'The Hi3D API is not available here. Make the model on the Hi3D website and upload it, or use the quick relief.'; return; }
  if (s.balance < need) {
    el.className = 'credit-line small warn';
    el.innerHTML = `Hi3D API balance is <b class="num">${s.balance}</b> credits (this needs ${need}). Make the model on the Hi3D website instead, download it, and press <b>Upload model from Hi3D website</b>.`;
  } else {
    el.className = 'credit-line small';
    el.innerHTML = `Uses <b class="num">${need}</b> of your <b class="num">${s.balance}</b> Hi3D credits.`;
  }
}

/** A 3D figure can stand up (as made) or lie on its widest side. Y-up formats (GLB, OBJ, FBX, Hi3D figures) stand with a 90° tip. */
function setupPoses(m, savedPose) {
  if (m.kind === 'local' || m.kind === 'relief') return;
  const yUp = m.kind === 'figure' || !['stl', '3mf'].includes(m.ext);
  // Lying: a Y-up model lies on its back with its front facing up (a flower shows its face, a bottle lies along the tile)
  m.poses = { stand: yUp ? { rotX: 90, rotY: 0 } : { rotX: 0, rotY: 0 }, lie: yUp ? { rotX: 0, rotY: 0 } : autoOrient(m.geometry, 'relief') };
  if (savedPose === 'lie' && m.baseRot) m.poses.lie = m.baseRot; // a saved tile keeps exactly the turn it was saved with
  m.pose = savedPose === 'lie' ? 'lie' : 'stand';
  m.baseRot = m.poses[m.pose];
}
const isFigure = (m) => Boolean(m?.poses);
function renderPose() {
  const m = state.models[state.modelIndex];
  $$('.pose-row').forEach((r) => { r.hidden = !isFigure(m); });
  if (!isFigure(m)) return;
  $$('.pose-seg button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === m.pose)));
  $$('.pose-note').forEach((n) => {
    n.textContent = m.pose === 'stand'
      ? 'Standing, like the real thing. Its base sinks 1 mm into the tile so it prints firmly. The Height slider in step 4 makes it taller or shorter.'
      : 'Lying on its back, front facing up: lower and sturdier, and the whole face is easy to feel.';
  });
}
function setPose(pose) {
  const m = state.models[state.modelIndex];
  if (!isFigure(m) || m.pose === pose) return;
  m.pose = pose; m.baseRot = m.poses[pose];
  state.settings.rotX = 0;
  if (!state.userHeight) { state.settings.modelMaxHeight = pose === 'stand' ? 40 : 12; syncTileInputs(); }
  state.dirty = true;
  renderPose(); scheduleBuild();
}
document.addEventListener('click', (e) => { const b = e.target.closest('.pose-seg button'); if (b) setPose(b.dataset.v); });

function addModel(m, select = true) {
  m.key = m.key || String(Date.now() + Math.random());
  if (!m.poses) setupPoses(m, m.pose);
  const existing = state.models.findIndex((x) => x.kind === 'local' && m.kind === 'local');
  if (existing >= 0) state.models[existing] = m; else state.models.unshift(m);
  if (select) selectModel(state.models.indexOf(m));
  renderModels();
}
function selectModel(i) {
  state.modelIndex = i;
  const m = state.models[i];
  if (m && !state.userHeight) {
    const relief = m.kind === 'relief' || m.kind === 'local';
    state.settings.modelMaxHeight = relief ? 5 : m.pose === 'lie' ? 12 : 40;
    syncTileInputs();
  }
  state.settings.rotX = 0; state.settings.rotZ = 0; state.settings.mirror = false;
  state.dirty = true;
  renderModels(); renderPose();
  scheduleBuild();
}
const KIND_LABEL = { relief: 'Hi3D relief', figure: 'Hi3D 3D figure', local: 'Quick relief', upload: 'Uploaded model' };
function renderModels() {
  const list = $('#model-list');
  $('#models').hidden = !state.models.length;
  list.innerHTML = state.models.map((m, i) => `<button type="button" class="model-item" data-i="${i}" aria-pressed="${i === state.modelIndex}">
    <span class="k">${esc(m.label || KIND_LABEL[m.kind])}</span><span class="m num">${esc(m.meta || '')}</span></button>`).join('');
}
$('#model-list').addEventListener('click', (e) => { const b = e.target.closest('.model-item'); if (b) selectModel(+b.dataset.i); });

/* Hi3D generation with resumable polling */
let job = null;
async function generate() {
  if (!state.photo) return toast('Add a photo first.');
  const kind = currentSource();
  const fd = new FormData();
  fd.append('photo', state.photo.blob, 'photo.jpg');
  fd.append('kind', kind);
  const zoneW = Math.max(20, state.settings.width * 0.58);
  fd.append('widthMm', String(Math.round(zoneW)));
  fd.append('heightMm', String(state.settings.modelMaxHeight || 5));
  showJob('Sending photo to Hi3D', 3);
  $('#btn-generate').disabled = true;
  try {
    const j = await api('/api/models', { method: 'POST', body: fd });
    job = { ...j, started: Date.now() };
    store.set('job', job);
    poll();
  } catch (e) {
    failJob(e.message);
    if (e.status === 402) { state.status && (state.status.hi3d.balance = 0); renderCreditLine(); }
  }
}
$('#btn-generate').addEventListener('click', generate);

let jobTimer = 0;
function showJob(text, pct) {
  const el = $('#job');
  el.hidden = false; el.classList.remove('fail');
  $('#job-state').textContent = text;
  if (pct != null) $('#job-bar').style.width = pct + '%';
  clearInterval(jobTimer);
  const t0 = job?.started || Date.now();
  jobTimer = setInterval(() => {
    const s = Math.round((Date.now() - t0) / 1000);
    $('#job-time').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }, 500);
}
function failJob(msg) {
  clearInterval(jobTimer);
  const el = $('#job');
  el.hidden = false; el.classList.add('fail');
  $('#job-state').textContent = 'Could not generate';
  $('#job-note').innerHTML = esc(msg) + ' The quick relief is ready as a backup.';
  $('#job-bar').style.width = '100%';
  $('#btn-generate').disabled = false;
  store.set('job', null);
  job = null;
}
const STATE_TEXT = { created: 'Queued at Hi3D', queueing: 'Waiting in the Hi3D queue', processing: 'Hi3D is sculpting', success: 'Downloading model' };
async function poll() {
  if (!job) return;
  try {
    const r = await api(`/api/models/${job.kind}/${encodeURIComponent(job.taskId)}`);
    const expected = job.kind === 'figure' ? 200 : 100;
    const el = (Date.now() - job.started) / 1000;
    const pct = Math.min(94, 6 + 88 * (1 - Math.exp(-el / (expected * 0.6))));
    showJob(STATE_TEXT[r.state] || r.state, pct);
    if (r.state === 'failed') return failJob('Hi3D could not build a model from this photo.');
    if (r.state === 'success' && r.url) {
      $('#job-bar').style.width = '100%';
      $('#job-state').textContent = 'Placing on the tile';
      const ext = r.file.split('.').pop();
      const g = await loadMesh(r.url, ext);
      const kind = job.kind;
      state.userHeight = false;
      addModel({ kind, url: r.url, ext, geometry: g, baseRot: autoOrient(g, kind), meta: `${Math.round(g.attributes.position.count / 3).toLocaleString()} triangles${r.credits ? ` · ${r.credits} credits` : ''}`, taskId: job.taskId });
      clearInterval(jobTimer);
      $('#job-state').textContent = 'Done';
      $('#job-note').textContent = 'Model from Hi3D is on the tile. Check its orientation in step 4.';
      $('#btn-generate').disabled = false;
      store.set('job', null);
      job = null;
      loadStatus();
      toast('Hi3D model is ready.');
      return;
    }
    setTimeout(poll, 4000);
  } catch (e) {
    if (e.status >= 500 || !e.status) setTimeout(poll, 6000); else failJob(e.message);
  }
}

/* local relief */
let lastHM = null;
async function makeLocal({ quiet = false } = {}) {
  if (!state.photo) return;
  try {
    const params = { sensitivity: +$('#l-sens').value, detail: +$('#l-detail').value, keepBackground: $('#l-bg').checked };
    const hm = await reliefFromPhoto(state.photo.url, params);
    lastHM = hm;
    $('#mask-preview').src = hm.preview;
    const g = heightfieldGeometry(hm, 50);
    const keepSel = state.modelIndex >= 0 && state.models[state.modelIndex]?.kind !== 'local';
    addModel({ kind: 'local', geometry: g, params, baseRot: { rotX: 0, rotY: 0 }, meta: `${hm.w} × ${hm.h} height map · ${Math.round(hm.coverage * 100)}% subject` }, !keepSel);
    if (!quiet) toast('Quick relief is on the tile.');
  } catch (e) { if (!quiet) toast('Quick relief failed: ' + esc(e.message), 'err'); }
}
const refreshLocalPreview = debounce(() => {
  $('#o-sens').textContent = Math.round(+$('#l-sens').value * 100) + '%';
  $('#o-detail').textContent = Math.round(+$('#l-detail').value * 100) + '%';
  if (state.photo) makeLocal({ quiet: true });
}, 220);
['#l-sens', '#l-detail', '#l-bg'].forEach((s) => $(s).addEventListener('input', refreshLocalPreview));
$('#btn-local').addEventListener('click', () => makeLocal());

/* upload a model (e.g. made on the Hi3D website) */
const MESH_RE = /\.(stl|glb|gltf|obj|fbx|3mf|zip)$/i;
async function uploadMesh(f) {
  if (!f) return;
  if (!MESH_RE.test(f.name)) return toast('Choose an STL, GLB, OBJ, FBX, 3MF or ZIP file.', 'err');
  const ext0 = f.name.split('.').pop().toLowerCase();
  // Read and simplify the model on this device first. A 100 MB Hi3D file becomes a ~15 MB STL,
  // so the upload is quick even to an online server. (ZIP and GLTF can hold several files: the server unpacks those.)
  let local = null, send = f;
  if (ext0 !== 'zip' && ext0 !== 'gltf') {
    const n0 = toastSticky(`Reading <b>${esc(f.name)}</b> on this device…`);
    const u = URL.createObjectURL(f);
    try { local = await loadMesh(u, ext0); } catch (err) { n0.close(); return toast('Could not read that model: ' + esc(err.message), 'err'); }
    finally { URL.revokeObjectURL(u); }
    n0.close();
    if (f.size > 8 * 1048576) send = new File([toBinarySTL(local)], f.name.replace(/\.[^.]+$/, '') + '.stl');
  }
  const fd = new FormData();
  fd.append('mesh', send, send.name);
  const labels = [$('#btn-upload-model'), $('#btn-upload-alt')];
  labels.forEach((l) => l.classList.add('busy'));
  const mb = (n) => (n / 1048576).toFixed(n > 10485760 ? 0 : 1);
  const note = toastSticky(`Uploading <b>${esc(f.name)}</b> (${mb(send.size)} MB)…`);
  try {
    // XHR instead of fetch: big Hi3D files take a while, so show progress
    const r = await new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('POST', '/api/models/upload');
      x.timeout = 15 * 60_000;
      x.upload.onprogress = (e) => { if (e.lengthComputable) note.set(`Uploading <b>${esc(f.name)}</b>: ${Math.round((e.loaded / e.total) * 100)}% of ${mb(e.total)} MB`); };
      x.onload = () => {
        let body = null; try { body = JSON.parse(x.responseText); } catch {}
        if (x.status >= 200 && x.status < 300 && body) resolve(body);
        else reject(new Error(body?.error || (x.status === 413 ? 'That file is too big for the server or the tunnel. Try the STL download, or open the Studio on the laptop itself.' : `Upload failed (${x.status})`)));
      };
      x.onerror = () => reject(new Error(OFFLINE_MSG()));
      x.ontimeout = () => reject(new Error('The upload took too long. Try again on the laptop itself, or download a smaller format (STL) from Hi3D.'));
      x.send(fd);
    });
    note.set(`Reading the 3D model…`);
    // ext = the format it came in, which says which way is up; the stored file may be the simplified STL
    const ext = local ? ext0 : r.file.split('.').pop();
    const g = local || await loadMesh(r.url, ext);
    const tris = Math.round(g.attributes.position.count / 3);
    const orig = g.userData.originalTris || tris;
    const meta = orig > tris * 1.2 ? `${fmtTris(orig)} → ${fmtTris(tris)} triangles` : `${fmtTris(tris)} triangles`;
    state.userHeight = false;
    addModel({ kind: 'upload', url: r.url, ext, geometry: g, label: f.name, meta });
    if (handoff.kind) { finishHandoff(); note.close(); return; }
    $('#models')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    note.close();
    toast('Model placed on the tile, standing up. Choose <b>Lying down</b> under the model list for a lower, sturdier tile.' + (orig > tris * 1.2 ? ` Simplified from ${fmtTris(orig)} to ${fmtTris(tris)} triangles so it stays fast.` : ''));
  } catch (err) { note.close(); toast(esc(err.message), 'err'); }
  finally { labels.forEach((l) => l.classList.remove('busy')); }
}
/** Binary STL of a geometry, in its own axes (used to send a simplified copy of a big model). */
function toBinarySTL(g) {
  const pos = g.attributes.position.array, idx = g.index?.array;
  const n = (idx ? idx.length : pos.length / 3) / 3;
  const buf = new ArrayBuffer(84 + n * 50), dv = new DataView(buf);
  dv.setUint32(80, n, true);
  let o = 84;
  for (let t = 0; t < n; t++) {
    o += 12; // normal left at 0: slicers recompute it
    for (let k = 0; k < 3; k++) {
      const v = (idx ? idx[t * 3 + k] : t * 3 + k) * 3;
      dv.setFloat32(o, pos[v], true); dv.setFloat32(o + 4, pos[v + 1], true); dv.setFloat32(o + 8, pos[v + 2], true);
      o += 12;
    }
    o += 2;
  }
  return buf;
}
const fmtTris = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e4 ? Math.round(n / 1e3) + 'k' : n.toLocaleString());
$('#mesh-file').addEventListener('change', (e) => { uploadMesh(e.target.files?.[0]); e.target.value = ''; });
// Drop a model file anywhere on the Shape step
{
  const zone = $('.step[data-step="shape"]');
  const hint = [$('#hi3d-web'), $('#mesh-drop')];
  const isFile = (e) => !handoff.dragging && [...(e.dataTransfer?.types || [])].includes('Files');
  zone.addEventListener('dragover', (e) => { if (!isFile(e)) return; e.preventDefault(); hint.forEach((h) => h.classList.add('over')); });
  zone.addEventListener('dragleave', (e) => { if (!zone.contains(e.relatedTarget)) hint.forEach((h) => h.classList.remove('over')); });
  zone.addEventListener('drop', (e) => {
    if (!isFile(e)) return;
    e.preventDefault(); hint.forEach((h) => h.classList.remove('over'));
    const f = [...e.dataTransfer.files].find((x) => MESH_RE.test(x.name));
    if (f) uploadMesh(f); else toast('That is not a 3D model. Drop an STL, GLB, OBJ, FBX, 3MF or ZIP.', 'err');
  });
}

/* Hi3D website hand-off. A web page cannot fill in another site's form, so SENTUH does everything around it:
   opens the right Hi3D panel, copies a description written for touch, offers the photos to drag in (and saves
   them to Downloads), then watches the Downloads folder (Chrome/Edge) and brings the finished model straight back. */
const HI3D_PANEL = { relief: 'https://www.hi3d.ai/workspace?panel=relief', figure: 'https://www.hi3d.ai/workspace?panel=generate-3d' };
const handoff = { kind: null, since: 0, dir: null, timer: null, sizes: new Map(), busy: false, dragging: false };
// Hi3D's web pages take only images (no text prompt), so SENTUH tells the user the few settings that matter for touch.
function handoffTips(kind) {
  const n = state.photos.length;
  return kind === 'relief'
    ? ['Leave <b>Remove Background</b> on, so only the subject is raised.', 'Choose <b>Private</b> if the photo is of a person or a school object.']
    : [n > 1 ? `Turn on <b>Multi-view</b> and drag in all ${n} photos (front first).` : 'Keep <b>Multi-view</b> off: one photo is fine.',
      '<b>Geometry</b> is enough: the tile is printed in one colour, and it is the fastest.',
      'Pose <b>None</b>, and <b>Private</b> if the photo is of a person.'];
}
// Hi3D opens in an ordinary tab. A small popup window crashes in some browsers (Brave) and can stop Hi3D's own Download button.
function openHi3d(kind) {
  return window.open(HI3D_PANEL[kind], 'hi3d');
}
// Saves the photos to Downloads, only when asked (for Hi3D's Upload button)
function savePhotos() {
  state.photos.forEach((p, i) => {
    const a = document.createElement('a');
    a.href = p.url; a.download = `${slug(state.words.subject || 'sentuh')}-${i + 1}.${(p.blob?.type || 'image/jpeg').split('/')[1].replace('jpeg', 'jpg')}`;
    document.body.appendChild(a); a.click(); a.remove();
  });
  toast(state.photos.length > 1 ? 'The photos are in your Downloads folder.' : 'The photo is in your Downloads folder.');
}
function startHandoff(kind) {
  if (!state.photos.length) { toast('Add a photo in step 1 first. Hi3D makes the model from it.', 'err'); go('photo'); return; }
  // (Hi3D must open during the click, or the browser blocks it.)
  const win = openHi3d(kind);
  sendToHelper(kind);
  handoff.kind = kind; handoff.since = Date.now(); handoff.sizes.clear();
  $('#handoff-open').href = HI3D_PANEL[kind];
  $('#handoff-photos').innerHTML = state.photos.map((p, i) =>
    `<img src="${esc(p.url)}" alt="Photo ${i + 1}" draggable="true" data-i="${i}" title="Drag me onto the Hi3D tab">`).join('');
  $('#handoff-photos-note').textContent = state.photos.length > 1 ? 'The first photo is the main one.' : '';
  $('#handoff-tips').innerHTML = handoffTips(kind).map((t) => `<li>${t}</li>`).join('');
  $('#handoff').hidden = false;
  $('#hi3d-web').scrollIntoView({ behavior: 'smooth', block: 'start' });
  toast(win ? 'Hi3D is open in a new tab. Drag the photo onto that tab, or press <b>Save photos</b> and use Hi3D’s Upload button.' : 'Your browser blocked the Hi3D tab. Press <b>Open Hi3D again</b>.');
  $('#handoff-helper').hidden = Boolean(helper());
  $('#handoff-step1').innerHTML = helper()
    ? '<b>The photo goes into Hi3D by itself.</b> If it does not, drag it onto the Hi3D tab.'
    : '<b>Drag the photo onto the Hi3D tab</b> at the top of the browser, wait for the tab to open, and drop it on the page. Or press <b>Save photos</b> and use Hi3D’s Upload button.';
  renderWatch();
  if (helper()) return;
  if (handoff.dir) startWatch(); else restoreDir();
}
/* The SENTUH helper (a small browser extension, see /helper) puts the photo into Hi3D and brings the
   downloaded model back here by itself. The page only talks to it through window messages. */
const helper = () => document.documentElement.dataset.sentuhHelper;
async function sendToHelper(kind) {
  if (!helper()) return;
  const photos = [];
  for (const [i, p] of state.photos.slice(0, 4).entries()) {
    const blob = p.blob || await (await fetch(p.url)).blob();
    photos.push({ name: `${slug(state.words.subject || 'sentuh')}-${i + 1}.jpg`, type: blob.type || 'image/jpeg', buf: await blob.arrayBuffer() });
  }
  window.postMessage({ sentuh: 'handoff', kind, photos }, location.origin);
}
window.addEventListener('message', (e) => {
  if (e.source !== window || e.origin !== location.origin) return;
  if (e.data?.sentuh === 'model' && e.data.buf) {
    if (!handoff.kind) handoff.kind = 'figure';
    toast(`Got <b>${esc(e.data.name)}</b> from Hi3D. Bringing it in…`);
    if (state.step !== 'shape') go('shape', { scroll: false });
    uploadMesh(new File([e.data.buf], e.data.name));
  } else if (e.data?.sentuh === 'note') toast(esc(e.data.text), 'err');
});
function finishHandoff() {
  stopWatch();
  handoff.kind = null;
  $('#handoff').hidden = true;
  toast('Your Hi3D model is on the tile. Now set the size and Braille.');
  go('tile');
}
function closeHandoff() { stopWatch(); handoff.kind = null; $('#handoff').hidden = true; }
const canWatch = 'showDirectoryPicker' in window;
function renderWatch() {
  const btn = $('#handoff-folder'), st = $('#handoff-status');
  $('#handoff-watch').classList.toggle('on', Boolean(handoff.dir));
  if (helper()) { btn.hidden = true; st.textContent = 'The SENTUH helper brings it back here by itself and opens step 4.'; return; }
  if (!canWatch) { btn.hidden = true; st.textContent = 'Then come back here and drop the file on this card (this browser cannot watch the Downloads folder).'; return; }
  btn.hidden = Boolean(handoff.dir);
  st.textContent = handoff.dir ? `Watching "${handoff.dir.name}" for the model…` : 'Or drop the downloaded file on this card.';
}
// remember the chosen folder between visits
const idb = () => new Promise((res, rej) => { const r = indexedDB.open('sentuh', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
async function kv(key, val) {
  const db = await idb();
  return new Promise((res) => {
    const tx = db.transaction('kv', val === undefined ? 'readonly' : 'readwrite');
    const rq = val === undefined ? tx.objectStore('kv').get(key) : tx.objectStore('kv').put(val, key);
    rq.onsuccess = () => res(rq.result); rq.onerror = () => res(null);
  });
}
async function restoreDir() {
  if (!canWatch) return;
  try {
    const h = await kv('downloads');
    if (h && (await h.queryPermission({ mode: 'read' })) === 'granted') { handoff.dir = h; renderWatch(); startWatch(); }
    else if (h) { handoff.saved = h; $('#handoff-folder').textContent = `Bring it back by itself: watch "${h.name}" again`; }
  } catch {}
}
$('#handoff-folder').addEventListener('click', async () => {
  try {
    if (handoff.saved && (await handoff.saved.requestPermission({ mode: 'read' })) === 'granted') handoff.dir = handoff.saved;
    else handoff.dir = await window.showDirectoryPicker({ id: 'sentuh-downloads', startIn: 'downloads', mode: 'read' });
    kv('downloads', handoff.dir);
    renderWatch(); startWatch();
  } catch (e) { if (e.name !== 'AbortError') toast(esc(e.message), 'err'); }
});
function startWatch() { stopWatch(); handoff.timer = setInterval(checkDownloads, 2000); checkDownloads(); }
function stopWatch() { clearInterval(handoff.timer); handoff.timer = null; }
async function checkDownloads() {
  if (!handoff.kind || !handoff.dir || handoff.busy) return;
  handoff.busy = true;
  try {
    for await (const [name, h] of handoff.dir.entries()) {
      if (h.kind !== 'file' || !MESH_RE.test(name)) continue;
      const f = await h.getFile();
      if (f.lastModified < handoff.since - 5000 || !f.size) continue;
      // wait until the browser has finished writing it (same size twice in a row)
      if (handoff.sizes.get(name) !== f.size) { handoff.sizes.set(name, f.size); continue; }
      stopWatch();
      $('#handoff-status').textContent = `Found ${name}. Bringing it in…`;
      await uploadMesh(f);
      if (handoff.kind) startWatch(); // the upload failed: keep watching
      break;
    }
  } catch (e) { $('#handoff-status').textContent = 'Lost access to the folder. Choose it again.'; handoff.dir = null; renderWatch(); }
  finally { handoff.busy = false; }
}
document.addEventListener('click', (e) => { const b = e.target.closest('[data-handoff]'); if (b) startHandoff(b.dataset.handoff); });
$('#handoff-close').addEventListener('click', closeHandoff);
$('#handoff-save').addEventListener('click', savePhotos);
$('#handoff-open').addEventListener('click', (e) => { e.preventDefault(); openHi3d(handoff.kind || 'relief'); });
$('#handoff-photos').addEventListener('dragstart', (e) => {
  const img = e.target.closest('img'); if (!img) return;
  handoff.dragging = true;
  const p = state.photos[+img.dataset.i];
  // gives other apps the real file, not just a link
  if (p?.blob) e.dataTransfer.setData('DownloadURL', `${p.blob.type || 'image/jpeg'}:${img.alt.replace(/\s/g, '-')}.jpg:${p.url}`);
});
document.addEventListener('dragend', () => { handoff.dragging = false; });
// Back from the Hi3D tab without a watched folder: point at the drop area
window.addEventListener('focus', () => {
  if (!handoff.kind) return;
  if (handoff.dir) { checkDownloads(); return; }
  if (Date.now() - handoff.since > 8000) { $('#hi3d-web').classList.add('over'); setTimeout(() => $('#hi3d-web').classList.remove('over'), 2500); }
});

/* ------------------------------------------------------------------ 4. tile */
let viewer = null;
function ensureViewer() {
  if (viewer) return viewer;
  viewer = createViewer($('#vp'), { bed: true });
  viewer.setColor(FILAMENT_COLORS[state.color]?.hex || FILAMENT_COLORS.bone.hex);
  return viewer;
}
const sw = $('#swatches');
sw.innerHTML = Object.entries(FILAMENT_COLORS).map(([k, c]) => `<button type="button" role="radio" aria-checked="${k === state.color}" aria-label="${c.name}" title="${c.name}" data-c="${k}" style="background:${c.hex}"></button>`).join('');
sw.addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  state.color = b.dataset.c; store.set('color', state.color);
  $$('button', sw).forEach((x) => x.setAttribute('aria-checked', String(x === b)));
  viewer?.setColor(FILAMENT_COLORS[state.color].hex);
});
$$('.vp-top .seg button').forEach((b) => b.addEventListener('click', () => { setPressed(b.parentElement, b); viewer?.view(b.dataset.view); }));
$('#vp-bed').addEventListener('change', (e) => viewer?.showBed(e.target.checked));

let buildQueued = false;
function scheduleBuild() {
  if (buildQueued) return;
  buildQueued = true;
  requestAnimationFrame(() => { buildQueued = false; build(); });
}
function build() {
  const m = state.models[state.modelIndex] || null;
  if (!m && !state.words.braille.text && !state.photo) return;
  const opts = { ...state.settings, braille: state.words.braille.text };
  let tile;
  try { tile = buildTile(opts, m); } catch (e) { console.error(e); toast('Could not build the tile: ' + esc(e.message), 'err'); return; }
  state.tile = tile;
  ensureViewer();
  const first = $('#vp-empty').hidden === false;
  $('#vp-empty').hidden = true;
  viewer.setTile(tile, { refit: first });
  const o = tile.options;
  $('#vp-dims').hidden = false;
  $('#vp-dims').textContent = `${o.width} × ${o.depth} × ${tile.height.toFixed(1)} mm`;
  renderCellMeter(tile);
  renderBraillePreview();
  if (state.step === 'print') renderPrint();
}

function renderCellMeter(tile) {
  const b = tile.braille;
  renderCells($('#cell-meter'), b.cells, { perLine: b.perLine, lines: tile.options.maxLines });
  const lines = b.lines.length;
  $('#cell-meter-text').innerHTML = b.used
    ? `<b class="num">${b.used}</b> of <b class="num">${b.capacity}</b> cells used · ${lines} line${lines > 1 ? 's' : ''} · <span class="num">${b.dots}</span> dots${b.overflow ? ' · <b style="color:var(--err)">does not fit</b>' : ''}`
    : 'No Braille title yet. Add one in step 2.';
}

function syncTileInputs() {
  const s = state.settings;
  $('#t-mh').value = s.modelMaxHeight; $('#o-mh').textContent = s.modelMaxHeight + ' mm';
  $('#t-ms').value = s.modelScale; $('#o-ms').textContent = Math.round(s.modelScale * 100) + '%';
  $('#t-w').value = s.width; $('#t-d').value = s.depth;
  $('#t-caps').checked = s.capitals; $('#t-ring').checked = s.ring; $('#t-embed').checked = s.embedTag;
  $('#t-tag').value = String(s.tagDiameter); $('#t-cut').checked = s.orientCut; $('#t-div').checked = s.divider;
  $('#ring-opts').hidden = !s.ring;
  const preset = $$('#size-seg button').find((b) => +b.dataset.w === s.width && +b.dataset.d === s.depth) || $('#size-seg button[data-w="0"]');
  setPressed($('#size-seg'), preset);
  $('#custom-size').hidden = preset.dataset.w !== '0';
  setPressed($('#dot-seg'), $$('#dot-seg button').find((b) => +b.dataset.v === s.dotHeight) || null);
  setPressed($('#thick-seg'), $$('#thick-seg button').find((b) => +b.dataset.v === s.thickness) || null);
}
function setSetting(k, v) { state.settings[k] = v; state.dirty = true; syncTileInputs(); scheduleBuild(); }

$('#size-seg').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.w === '0') { setPressed($('#size-seg'), b); $('#custom-size').hidden = false; $('#t-w').focus(); return; }
  state.settings.width = +b.dataset.w; state.settings.depth = +b.dataset.d;
  setSetting('width', +b.dataset.w);
  viewer && state.tile && viewer.setTile(state.tile, { refit: true });
});
const sizeInput = debounce(() => {
  const w = Math.min(400, Math.max(30, +$('#t-w').value || 80));
  const d = Math.min(400, Math.max(30, +$('#t-d').value || 60));
  state.settings.width = w; state.settings.depth = d; state.dirty = true;
  scheduleBuild();
  setTimeout(() => viewer && state.tile && viewer.setTile(state.tile, { refit: true }), 50);
}, 300);
$('#t-w').addEventListener('input', sizeInput); $('#t-d').addEventListener('input', sizeInput);
$('#t-mh').addEventListener('input', (e) => { state.userHeight = true; state.settings.modelMaxHeight = +e.target.value; $('#o-mh').textContent = e.target.value + ' mm'; scheduleBuild(); });
$('#t-ms').addEventListener('input', (e) => { state.settings.modelScale = +e.target.value; $('#o-ms').textContent = Math.round(e.target.value * 100) + '%'; scheduleBuild(); });
$('#rot-z').addEventListener('click', () => setSetting('rotZ', (state.settings.rotZ + 90) % 360));
$('#rot-x').addEventListener('click', () => setSetting('rotX', (state.settings.rotX + 90) % 360));
$('#mirror').addEventListener('click', () => setSetting('mirror', !state.settings.mirror));
$('#dot-seg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setSetting('dotHeight', +b.dataset.v); });
$('#thick-seg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setSetting('thickness', +b.dataset.v); });
$('#t-caps').addEventListener('change', (e) => setSetting('capitals', e.target.checked));
$('#t-ring').addEventListener('change', (e) => setSetting('ring', e.target.checked));
$('#t-embed').addEventListener('change', (e) => setSetting('embedTag', e.target.checked));
$('#t-tag').addEventListener('change', (e) => setSetting('tagDiameter', +e.target.value));
$('#t-cut').addEventListener('change', (e) => setSetting('orientCut', e.target.checked));
$('#t-div').addEventListener('change', (e) => setSetting('divider', e.target.checked));

/* ------------------------------------------------------------------ 5. print */
const pSel = $('#p-printer');
pSel.innerHTML = Object.entries(PRINTERS).map(([k, p]) => `<option value="${k}">${p.name}</option>`).join('') + '<option value="custom">Other printer (set bed size)</option>';
pSel.value = state.print.printer;
$('#p-infill').value = String(state.print.infill);
$('#p-price').value = state.print.price;
if (state.print.bed) { $('#b-x').value = state.print.bed[0]; $('#b-y').value = state.print.bed[1]; $('#b-z').value = state.print.bed[2]; }
const savePrint = () => { store.set('print', state.print); renderPrint(); };
pSel.addEventListener('change', () => { state.print.printer = pSel.value; savePrint(); });
$('#p-infill').addEventListener('change', (e) => { state.print.infill = +e.target.value; savePrint(); });
$('#p-price').addEventListener('input', (e) => { state.print.price = +e.target.value || 45; savePrint(); });
$('#p-layer').addEventListener('change', (e) => { state.settings.layerHeight = +e.target.value; scheduleBuild(); });
['#b-x', '#b-y', '#b-z', '#b-speed'].forEach((s) => $(s).addEventListener('input', () => {
  state.print.bed = [+$('#b-x').value || 220, +$('#b-y').value || 220, +$('#b-z').value || 250];
  state.print.flow = +$('#b-speed').value;
  savePrint();
}));

function printerObj() {
  if (state.print.printer !== 'custom') return PRINTERS[state.print.printer] || PRINTERS.a1mini;
  const bed = state.print.bed || [220, 220, 250];
  const flow = state.print.flow || 6.5;
  return { name: 'Your printer', bed, flow, layerSec: flow > 5 ? 2.2 : 3, startSec: 200 };
}
const calibKey = () => 'calib.' + state.print.printer;
function renderPrint() {
  const tile = state.tile;
  $('#custom-bed').hidden = state.print.printer !== 'custom';
  const pr = printerObj();
  $('#howto-printer').textContent = pr.name;
  if (!tile) { $('#m-g').textContent = '-'; return; }
  const calib = store.get(calibKey(), { g: 1, t: 1 });
  const e = estimate(tile, { printer: pr, infill: state.print.infill, pricePerKg: state.print.price, calib });
  state.estimate = e;
  state.rawEstimate = estimate(tile, { printer: pr, infill: state.print.infill, pricePerKg: state.print.price });
  $('#m-g').textContent = e.grams.toFixed(1) + ' g';
  $('#m-len').textContent = e.lengthM.toFixed(2) + ' m of 1.75 mm';
  $('#m-time').textContent = fmtTime(e.seconds);
  $('#m-layers').textContent = `${e.layers} layers at ${tile.options.layerHeight} mm`;
  $('#m-cost').textContent = 'RM ' + e.cost.toFixed(2);
  $('#m-cost-s').textContent = `filament ${e.filamentCost.toFixed(2)}${e.nfc ? ` + NFC ${e.nfc.toFixed(2)}` : ''} + power ${e.power.toFixed(2)}`;
  const o = tile.options;
  $('#m-size').textContent = `${o.width}×${o.depth}×${tile.height.toFixed(1)}`;
  $('#m-fit').innerHTML = e.fits ? `fits ${pr.bed[0]}×${pr.bed[1]} bed` : `<b style="color:var(--err)">bigger than the ${pr.bed[0]}×${pr.bed[1]} bed</b>`;
  const cs = $('#calib-status');
  cs.innerHTML = calib.g !== 1 || calib.t !== 1
    ? `<b>Calibrated</b> for ${esc(pr.name)} (grams ×${calib.g.toFixed(2)}, time ×${calib.t.toFixed(2)}).`
    : `Estimate from geometry: ${e.printedCm3.toFixed(1)} cm³ printed of ${e.volumeCm3.toFixed(1)} cm³ solid. Calibrate once below to match your slicer exactly.`;
  const pc = $('#pause-callout');
  if (tile.pause) {
    pc.hidden = false;
    $('#pause-text').innerHTML = `in the slicer, add a pause at <b>layer ${tile.pause.beforeLayer}</b> (Z ${tile.pause.resumeZ.toFixed(2)} mm, ${tile.options.layerHeight} mm layers). When the printer stops, drop the ${tile.options.tagDiameter} mm NTAG213 sticker into the round pocket, then resume. The pocket is ${tile.pause.pocketDepth} mm deep.`;
    $('#howto-pause').hidden = false;
    $('#howto-pause').innerHTML = `Drag the layer slider to <b>layer ${tile.pause.beforeLayer}</b> (Z ${tile.pause.resumeZ.toFixed(2)}), right click, <b>Add pause</b>.`;
  } else {
    pc.hidden = true;
    $('#howto-pause').innerHTML = tile.options.ring ? 'No pause needed: stick the NFC tag under the ring after printing.' : 'No pause needed.';
  }
}
$('#c-save').addEventListener('click', () => {
  const g = +$('#c-g').value, t = (+$('#c-h').value || 0) * 3600 + (+$('#c-m').value || 0) * 60;
  if (!state.rawEstimate) return toast('Build a tile first.');
  if (!g && !t) return toast('Type the grams and/or time from your slicer.');
  const cur = store.get(calibKey(), { g: 1, t: 1 });
  const next = { g: g ? g / state.rawEstimate.grams : cur.g, t: t ? t / state.rawEstimate.seconds : cur.t };
  store.set(calibKey(), next);
  renderPrint();
  toast('Calibrated. Every tile on this printer now uses your slicer numbers.');
});
$('#c-reset').addEventListener('click', () => { store.set(calibKey(), { g: 1, t: 1 }); renderPrint(); });

function needApproval() {
  if (state.words.approved) return false;
  go('words');
  const a = $('#approve');
  a.classList.remove('need'); void a.offsetWidth; a.classList.add('need');
  toast('Please check the words and tick the approval box before printing.');
  return true;
}
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
async function exportTile(fmt) {
  if (!state.tile) return toast('Nothing to print yet.');
  if (needApproval()) return;
  if (state.tile.braille.overflow) toast('Heads up: the Braille title does not fully fit.', 'err');
  const pr = printerObj();
  const title = state.words.title.en || state.words.subject || 'SENTUH tile';
  const o = state.tile.options;
  const name = `sentuh-${slug(state.words.braille.text || state.words.subject)}-${o.width}x${o.depth}.${fmt}`;
  const blob = fmt === '3mf' ? to3MF(state.tile, { title, bedCenter: [pr.bed[0] / 2, pr.bed[1] / 2] }) : toSTL(state.tile, title);
  download(blob, name);
  toast(`<b>${esc(name)}</b> saved. Open it in your slicer.`);
  try {
    await saveTile({ quiet: true });
    const fd = new FormData();
    fd.append('file', blob, name);
    fd.append('meta', JSON.stringify({ format: fmt, grams: +state.estimate?.grams.toFixed(1), seconds: Math.round(state.estimate?.seconds || 0), size: [o.width, o.depth, +state.tile.height.toFixed(1)], pause: state.tile.pause }));
    await api(`/api/tiles/${state.id}/prints`, { method: 'POST', body: fd });
  } catch {}
}
$('#dl-3mf').addEventListener('click', () => exportTile('3mf'));
$('#dl-stl').addEventListener('click', () => exportTile('stl'));
$('#dl-test').addEventListener('click', () => {
  const pr = printerObj();
  download(to3MF(buildCalibrationStrip(), { title: 'SENTUH Braille test strip', bedCenter: [pr.bed[0] / 2, pr.bed[1] / 2] }), 'sentuh-braille-test-strip.3mf');
  toast('Test strip: rows from top are 0.2, 0.35, 0.5 and 0.65 mm dots (1 to 4 bars on the left).');
});

/* ------------------------------------------------------------------ save + tap */
function tileData() {
  const m = state.models[state.modelIndex];
  const w = state.words;
  return {
    subject: w.subject, category: w.category, touch_tips: w.touch_tips,
    title: w.title, tour: w.tour, facts: w.facts,
    braille: { ...w.braille, ...(state.tile ? { cells: state.tile.braille.used, lines: state.tile.braille.lines.length } : {}) },
    braille_title: w.braille_title,
    approved: w.approved, approvedBy: w.approvedBy,
    defaultLang: w.braille.lang,
    settings: state.settings,
    model: m ? { kind: m.kind, url: m.url || null, ext: m.ext || null, baseRot: m.baseRot, pose: m.pose || null, params: m.params || null, label: m.label || null, taskId: m.taskId || null } : null,
  };
}
async function saveTile({ quiet = false } = {}) {
  const data = tileData();
  let t;
  if (state.id) {
    t = await api(`/api/tiles/${state.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    if (state.photosDirty) {
      const fd = new FormData();
      if (state.photo?.blob) fd.append('photo', state.photo.blob, 'photo.jpg');
      state.photos.slice(1).forEach((p, i) => fd.append('extra', p.blob, `view-${i + 1}.jpg`));
      t = await api(`/api/tiles/${state.id}/photos`, { method: 'POST', body: fd });
    }
  } else {
    const fd = new FormData();
    fd.append('data', JSON.stringify(data));
    if (state.photo?.blob) fd.append('photo', state.photo.blob, 'photo.jpg');
    state.photos.slice(1).forEach((p, i) => fd.append('extra', p.blob, `view-${i + 1}.jpg`));
    t = await api('/api/tiles', { method: 'POST', body: fd });
    state.id = t.id;
  }
  state.photosDirty = false;
  state.audio = t.audio || {};
  state.voice = t.voice || {};
  state.dirty = false;
  setCurrent(state.id);
  renderTap();
  if (!quiet) toast('Tile saved to the library.');
  return t;
}
$('#btn-save').addEventListener('click', async () => {
  if (!state.words.title.ms && !state.words.title.en && !state.words.subject) return toast('Add at least a subject or title in step 2.');
  try { await saveTile(); } catch (e) { toast(esc(e.message), 'err'); }
});

function tapUrl() { return `${state.status?.base || location.origin}/t/${state.id}`; }
function renderTap() {
  if (!state.id) return;
  const url = tapUrl();
  $('#btn-save').textContent = 'Save changes';
  $('#tap-url').hidden = false;
  $('#tap-link').textContent = url;
  const open = $('#tap-open'); open.hidden = false; open.href = '/t/' + state.id;
  $('#qr').innerHTML = `<img alt="QR code for ${esc(url)}" src="/api/qr?d=${encodeURIComponent(url)}">`;
  const help = $('#nfc-help');
  help.hidden = false;
  if ('NDEFReader' in window) {
    $('#btn-nfc').hidden = false;
    help.textContent = 'Tap "Write NFC tag", then hold the back of this phone on the sticker.';
  } else {
    const local = /localhost|127\.0\.0\.1/.test(url);
    help.innerHTML = (local ? '<b>This link only works on this laptop.</b> Set PUBLIC_URL in .env or open the Studio from the Wi-Fi address so phones can reach it. ' : '')
      + 'To write the tag: install <b>NFC Tools</b> on any phone, choose Write, Add a record, URL, paste the link, then hold the phone on the sticker. NTAG213 holds up to 132 characters, this link is <b class="num">' + url.length + '</b>.';
  }
  $('#voices').hidden = false;
  renderVoices();
}
$('#btn-copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(tapUrl()); toast('Link copied.'); }
  catch { toast(tapUrl()); }
});
$('#btn-nfc').addEventListener('click', async () => {
  try {
    const ndef = new window.NDEFReader();
    toast('Hold the phone on the NFC sticker now…');
    await ndef.write({ records: [{ recordType: 'url', data: tapUrl() }] });
    toast('NFC tag written. Tap it to test.');
  } catch (e) { toast('Could not write the tag: ' + esc(e.message), 'err'); }
});

function renderVoices() {
  const row = $('#voice-row');
  const v = state.voice || {};
  row.innerHTML = LANG_KEYS.map((l) => {
    const item = v[l];
    const stale = item && item.text !== state.words.tour[l];
    const cls = !item ? '' : stale ? 'warn' : 'ok';
    const label = !item ? 'not made' : stale ? 'text changed' : 'ready';
    return `<span class="chip ${cls}" title="${esc(LANGS[l].label)}">${esc(LANGS[l].short)} · ${label}${item ? ` <a href="${item.url}" target="_blank" aria-label="Play">▶</a>` : ''}</span>`;
  }).join('');
  if (!state.status?.tts) { $('#btn-voices').disabled = true; $('#btn-voices').title = 'Needs GEMINI_API_KEY in .env'; }
}
$('#btn-voices').addEventListener('click', async () => {
  const b = $('#btn-voices');
  b.disabled = true; b.textContent = 'Recording voices…';
  try {
    await saveTile({ quiet: true });
    const r = await api(`/api/tiles/${state.id}/voices`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    state.voice = r.tile.voice || {};
    renderVoices();
    toast(r.errors?.length ? `Voices made with ${r.errors.length} problem(s): ${esc(r.errors[0])}` : 'Natural voices ready in all four languages.', r.errors?.length ? 'err' : '');
  } catch (e) { toast(esc(e.message), 'err'); }
  b.disabled = false; b.textContent = 'Make voices';
});

/* ------------------------------------------------------------------ library */
const lib = $('#library');
async function openLibrary() {
  lib.hidden = false;
  const list = $('#lib-list');
  list.innerHTML = '<p class="lib-empty">Loading…</p>';
  try {
    const tiles = await api('/api/tiles');
    if (!tiles.length) { list.innerHTML = '<p class="lib-empty">No tiles yet. Save one in step 5.</p>'; return; }
    list.innerHTML = tiles.map((t) => `<div class="lib-item">
      ${t.photo ? `<img src="${esc(t.photo)}" alt="">` : '<span class="ph"></span>'}
      <div><span class="t">${esc(t.title?.en || t.title?.ms || t.subject || 'Untitled')}</span>
      <span class="meta num">${new Date(t.createdAt).toLocaleDateString()} · ${t.taps} listens · ${t.printed} prints${t.approved ? '' : ' · not approved'}</span></div>
      <div class="acts"><a class="btn sm ghost" href="/t/${t.id}" target="_blank">Tap page</a><button class="btn sm" data-open="${t.id}">Open</button><button class="btn sm ghost icon" data-del="${t.id}" aria-label="Remove"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13"/></svg></button></div>
    </div>`).join('');
  } catch (e) { list.innerHTML = `<p class="lib-empty">${esc(e.message)}</p>`; }
}
$('#btn-library').addEventListener('click', openLibrary);
lib.addEventListener('click', async (e) => {
  if (e.target.closest('[data-close]')) { lib.hidden = true; return; }
  const o = e.target.closest('[data-open]');
  if (o) { lib.hidden = true; await loadTile(o.dataset.open); return; }
  const d = e.target.closest('[data-del]');
  if (d && confirm('Remove this tile from the library? (It is kept in data/tiles/_deleted)')) {
    await api('/api/tiles/' + d.dataset.del, { method: 'DELETE' });
    if (state.id === d.dataset.del) { state.id = null; setCurrent(null); }
    openLibrary();
  }
});
addEventListener('keydown', (e) => { if (e.key === 'Escape') lib.hidden = true; });

async function loadTile(id, { silent = false } = {}) {
  try {
    const t = await api('/api/tiles/' + id);
    state.id = t.id;
    setCurrent(t.id);
    const w = blankWords();
    Object.assign(w, {
      subject: t.subject || '', category: t.category || '', touch_tips: t.touch_tips || '',
      braille: { lang: t.braille?.lang || 'ms', text: t.braille?.text || '' },
      braille_title: t.braille_title || { ms: '', en: '' },
      approved: Boolean(t.approved), approvedBy: t.approvedBy || w.approvedBy,
    });
    for (const l of LANG_KEYS) {
      w.title[l] = t.title?.[l] || ''; w.tour[l] = t.tour?.[l] || '';
      w.facts[l] = [0, 1, 2].map((i) => t.facts?.[l]?.[i] || '');
    }
    state.words = w;
    state.audio = t.audio || {}; state.voice = t.voice || {};
    state.settings = { ...DEFAULTS, ...(t.settings || {}) };
    state.userHeight = true;
    $('#subject').value = w.subject; $('#braille-text').value = w.braille.text;
    $('#approved').checked = w.approved; $('#approved-by').value = w.approvedBy;
    setPressed($('#braille-lang'), $(`#braille-lang button[data-v="${w.braille.lang}"]`));
    syncTileInputs();
    state.models = []; state.modelIndex = -1;
    state.photos = [];
    for (const u of [t.photo, ...(t.photos || [])].filter(Boolean)) {
      try {
        const blob = await (await fetch(u)).blob();
        state.photos.push({ blob, url: URL.createObjectURL(blob), name: t.subject, serverUrl: u });
      } catch {}
    }
    state.photo = state.photos[0] || null;
    state.photosDirty = false;
    showMain(); renderAiButton();
    const m = t.model;
    if (m?.url) {
      try {
        const fileExt = m.url.split('?')[0].split('.').pop().toLowerCase();
        const g = await loadMesh(m.url, ['stl', 'glb', 'gltf', 'obj', 'fbx', '3mf'].includes(fileExt) ? fileExt : m.ext);
        addModel({ kind: m.kind, url: m.url, ext: m.ext, geometry: g, baseRot: m.baseRot || { rotX: 0, rotY: 0 }, pose: m.pose || (m.kind === 'upload' ? 'lie' : 'stand'), label: m.label, meta: 'saved model', taskId: m.taskId });
      } catch { toast('The saved model file is missing. Showing the quick relief instead.', 'err'); }
    }
    if (m?.kind === 'local' && m.params) {
      $('#l-sens').value = m.params.sensitivity; $('#l-detail').value = m.params.detail; $('#l-bg').checked = m.params.keepBackground;
    }
    if (state.photo && (!m || m.kind === 'local' || !state.models.length)) await makeLocal({ quiet: true });
    state.settings = { ...DEFAULTS, ...(t.settings || {}) };
    syncTileInputs();
    renderLang(); renderTabsTicks(); renderBraillePreview(); renderTap();
    scheduleBuild();
    state.dirty = false;
    if (!silent) { go('tile'); toast(`Opened <b>${esc(t.title?.en || t.subject || 'tile')}</b>.`); }
  } catch (e) {
    if (!silent) toast(esc(e.message), 'err');
    setCurrent(null);
  }
}

function setCurrent(id) {
  const u = new URL(location.href);
  if (id) u.searchParams.set('tile', id); else u.searchParams.delete('tile');
  history.replaceState(null, '', u.pathname + u.search + u.hash);
}
$('#btn-new').addEventListener('click', () => {
  if (state.dirty && !confirm('Start a new tile? Unsaved changes on this one will be lost.')) return;
  setCurrent(null); store.set('job', null);
  location.href = '/studio';
});
addEventListener('beforeunload', (e) => { if (state.dirty && state.photo && !state.id) { e.preventDefault(); e.returnValue = ''; } });

/* ------------------------------------------------------------------ boot */
syncTileInputs();
$('#o-sens').textContent = '50%'; $('#o-detail').textContent = '35%';
await loadStatus();
// A new visit starts clean at step 1. Only a link with ?tile=… (set when a tile is saved or opened) reopens one.
localStorage.removeItem('sentuh.current');
const cur = new URLSearchParams(location.search).get('tile');
if (cur) await loadTile(cur, { silent: true });
go(cur && state.id ? 'tile' : 'photo', { scroll: false });
const pending = store.get('job', null);
if (pending && Date.now() - pending.started < 3600_000) { job = pending; showJob('Checking on Hi3D', 50); poll(); }
if (location.hash === '#library') openLibrary();
setInterval(loadStatus, 60_000);
