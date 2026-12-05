// The page an NFC tap opens. Built for blind and low-vision readers: one huge button, big text, sound first.
import { mountPins } from './pins.js';
import { speak, stop as stopTTS, hasVoice, LANGS } from './speech.js';
import { toCells, toUnicode } from './braille.js';

const $ = (s) => document.querySelector(s);
const id = location.pathname.split('/').filter(Boolean).pop();
const UI = {
  ms: { listen: 'Dengar', stop: 'Berhenti', facts: 'Fakta', ask: 'Tanya', hint: 'Tekan butang besar untuk mendengar.', listening: 'Saya sedang mendengar…', type: 'Taip soalan anda', thinking: 'Sebentar…', you: 'Anda bertanya', missing: 'Jubin ini tidak dijumpai.', noAnswer: 'Maaf, saya tidak dapat menjawab sekarang.', ready: 'Sedia', notHeard: 'Saya tidak dengar soalan. Tekan Tanya dan cuba lagi.', micBlocked: 'Mikrofon disekat. Benarkan mikrofon untuk laman ini, atau taip soalan anda.', needHttps: 'Mikrofon memerlukan pautan https. Taip soalan anda di bawah.' },
  en: { listen: 'Listen', stop: 'Stop', facts: 'Facts', ask: 'Ask', hint: 'Press the big button to listen.', listening: 'Listening…', type: 'Type your question', thinking: 'One moment…', you: 'You asked', missing: 'This tile was not found.', noAnswer: "Sorry, I can't answer right now.", ready: 'Ready', notHeard: "I didn't hear a question. Press Ask and try again.", micBlocked: 'The microphone is blocked. Allow it for this page, or type your question.', needHttps: 'The microphone needs an https link. Type your question below.' },
  zh: { listen: '收听', stop: '停止', facts: '小知识', ask: '提问', hint: '按下大按钮收听。', listening: '正在听…', type: '输入你的问题', thinking: '请稍等…', you: '你的问题', missing: '找不到这块触摸板。', noAnswer: '抱歉，现在无法回答。', ready: '准备好了', notHeard: '我没有听到问题。请按提问再试一次。', micBlocked: '麦克风被阻止。请允许此页面使用麦克风，或输入你的问题。', needHttps: '麦克风需要 https 链接。请在下面输入你的问题。' },
  ta: { listen: 'கேளுங்கள்', stop: 'நிறுத்து', facts: 'தகவல்கள்', ask: 'கேள்வி', hint: 'கேட்க பெரிய பொத்தானை அழுத்துங்கள்.', listening: 'கேட்கிறேன்…', type: 'உங்கள் கேள்வியை எழுதுங்கள்', thinking: 'ஒரு நிமிடம்…', you: 'உங்கள் கேள்வி', missing: 'இந்த ஓடு கிடைக்கவில்லை.', noAnswer: 'மன்னிக்கவும், இப்போது பதில் சொல்ல முடியவில்லை.', ready: 'தயார்', notHeard: 'கேள்வி கேட்கவில்லை. கேள்வி பொத்தானை அழுத்தி மீண்டும் முயற்சிக்கவும்.', micBlocked: 'மைக்ரோஃபோன் தடுக்கப்பட்டுள்ளது. இந்தப் பக்கத்திற்கு அனுமதி கொடுங்கள், அல்லது கேள்வியை எழுதுங்கள்.', needHttps: 'மைக்ரோஃபோனுக்கு https இணைப்பு தேவை. கீழே உங்கள் கேள்வியை எழுதுங்கள்.' },
};

let tile = null;
let lang = localStorage.getItem('sentuh.lang') || null;
let audio = null;
let playing = null; // 'tour' | 'facts' | 'answer'

localStorage.removeItem('sentuh.hc');
const pins = mountPins($('#pins'), { tint: 'dark', words: [], spacing: 30, intensity: 0.8, radius: 90 });

function setLang(l) {
  lang = l;
  localStorage.setItem('sentuh.lang', l);
  document.documentElement.lang = l === 'zh' ? 'zh-Hans' : l;
  document.querySelectorAll('#langs button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lang === l)));
  const u = UI[l];
  $('#listen-label').textContent = playing ? u.stop : u.listen;
  $('#facts-label').textContent = u.facts;
  $('#ask-label').textContent = u.ask;
  $('#hint').textContent = u.hint;
  $('#ask-input').placeholder = u.type;
  if (tile) {
    $('#title').textContent = tile.title?.[l] || tile.title?.en || tile.subject || '';
    document.title = ($('#title').textContent || 'SENTUH') + ' · SENTUH';
    showText(tile.tour?.[l] || '');
  }
}

function showText(text, active = -1) {
  const el = $('#text');
  el.innerHTML = '';
  const parts = String(text).match(/[^.!?。！？]+[.!?。！？]*\s*/g) || [];
  parts.forEach((p, i) => {
    const s = document.createElement('span');
    s.textContent = p;
    if (i === active) s.className = 'now';
    el.appendChild(s);
  });
}

function stopAll() {
  stopTTS();
  if (audio) { audio.pause(); audio = null; }
  playing = null;
  $('#listen').classList.remove('playing');
  $('#facts').classList.remove('on');
  $('#listen-label').textContent = UI[lang].listen;
}

function playUrl(url) {
  return new Promise((resolve) => {
    audio = new Audio(url);
    audio.onended = () => resolve(true);
    audio.onerror = () => resolve(false);
    audio.play().catch(() => resolve(false));
  });
}

/** Best available voice: teacher recording > AI natural voice (if text unchanged) > phone voice > server voice. */
async function say(kind, text) {
  const key = kind === 'facts' ? `${lang}-facts` : lang;
  const teacher = kind === 'tour' ? tile.audio?.[lang] : null;
  const ai = tile.voice?.[key];
  if (teacher && await playUrl(teacher)) return;
  if (playing !== kind) return;
  if (ai && ai.text === text && await playUrl(ai.url)) return;
  if (playing !== kind) return;
  if (hasVoice(lang)) {
    await speak(text, lang);
    return;
  }
  // Phone has no voice for this language: ask the server to speak it
  try {
    const r = await fetch('/api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, lang }) });
    if (r.ok) await playUrl(URL.createObjectURL(await r.blob()));
    else await speak(text, lang);
  } catch { await speak(text, lang); }
}

async function play(kind) {
  if (!tile) return;
  if (playing === kind) { stopAll(); return; }
  stopAll();
  playing = kind;
  navigator.vibrate?.(30);
  const text = kind === 'facts' ? (tile.facts?.[lang] || []).filter(Boolean).join(' ') : tile.tour?.[lang] || '';
  if (kind === 'tour') { $('#listen').classList.add('playing'); $('#listen-label').textContent = UI[lang].stop; }
  else $('#facts').classList.add('on');
  showText(text);
  fetch(`/api/tiles/${id}/tap`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lang, kind: 'listen' }) }).catch(() => {});
  const r = $('#listen').getBoundingClientRect();
  pins.pulse(r.left + r.width / 2, r.top + r.height / 2);
  await say(kind, text);
  if (playing === kind) stopAll();
}

/* ------------- ask (Tanya) ------------- */
// Records the question as WAV in the browser (works in Chrome, Edge, Safari and Firefox),
// then Gemini transcribes and answers it in the chosen language.
async function ask(q) {
  q = String(q || '').trim();
  if (!q) return;
  stopAll();
  const ans = showQA(q, UI[lang].thinking);
  let answer = null;
  try {
    const r = await fetch('/api/ask', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, q, lang }) });
    answer = (await r.json()).answer;
  } catch {}
  if (!answer) answer = localAnswer(q);
  await speakAnswer(ans, answer);
}
function showQA(q, status) {
  const box = $('#answer');
  box.hidden = false;
  box.innerHTML = '';
  const who = document.createElement('b');
  who.textContent = q ? `${UI[lang].you}: “${q}”` : UI[lang].you;
  const ans = document.createElement('span');
  ans.textContent = status;
  box.append(who, ans);
  return { who, ans };
}
async function speakAnswer(el, answer) {
  el.ans.textContent = answer;
  playing = 'answer';
  await say('answer', answer);
  if (playing === 'answer') stopAll();
}
// Offline fallback: pick the fact that shares the most words with the question
function localAnswer(q) {
  const facts = (tile.facts?.[lang] || []).filter(Boolean);
  const words = q.toLowerCase().split(/\W+/).filter((w) => w.length > 2);
  let best = null, score = 0;
  for (const f of facts) {
    const s = words.filter((w) => f.toLowerCase().includes(w)).length;
    if (s > score) { score = s; best = f; }
  }
  return best || facts[0] || UI[lang].noAnswer;
}

let rec = null;
function encodeWav(chunks, inRate, outRate = 16000) {
  let len = 0;
  for (const c of chunks) len += c.length;
  const all = new Float32Array(len);
  let o = 0;
  for (const c of chunks) { all.set(c, o); o += c.length; }
  const ratio = inRate / outRate;
  const n = Math.floor(all.length / ratio);
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const w = (off, str) => { for (let i = 0; i < str.length; i++) v.setUint8(off + i, str.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, outRate, true); v.setUint32(28, outRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    // simple averaging low-pass while downsampling
    const a = Math.floor(i * ratio), b = Math.min(all.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let k = a; k < b; k++) sum += all[k];
    const x = Math.max(-1, Math.min(1, sum / Math.max(1, b - a)));
    v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}

async function startRecording() {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    showQA('', UI[lang].needHttps);
    $('#ask-form').hidden = false;
    return;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (e) {
    showQA('', UI[lang].micBlocked);
    $('#ask-form').hidden = false;
    return;
  }
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx();
  await ctx.resume().catch(() => {});
  const src = ctx.createMediaStreamSource(stream);
  const node = ctx.createScriptProcessor(4096, 1, 1);
  const chunks = [];
  const t0 = performance.now();
  let heard = false, lastLoud = t0;
  rec = { stream, ctx, node, src, chunks, done: false };
  node.onaudioprocess = (ev) => {
    if (rec?.done) return;
    const d = ev.inputBuffer.getChannelData(0);
    chunks.push(new Float32Array(d));
    let sum = 0;
    for (let i = 0; i < d.length; i++) sum += d[i] * d[i];
    const rms = Math.sqrt(sum / d.length);
    const now = performance.now();
    if (rms > 0.018) { heard = true; lastLoud = now; }
    // stop after 1.5 s of quiet once speech started, after 6 s with no speech, or at 15 s
    if ((heard && now - lastLoud > 1500) || (!heard && now - t0 > 6000) || now - t0 > 15000) finishRecording(heard);
  };
  src.connect(node);
  node.connect(ctx.destination);
  $('#ask').classList.add('on');
  $('#ask-label').textContent = UI[lang].listening;
  navigator.vibrate?.([20, 60, 20]);
}

async function finishRecording(heard = true) {
  if (!rec || rec.done) return;
  rec.done = true;
  const { stream, ctx, node, src, chunks } = rec;
  rec = null;
  try { src.disconnect(); node.disconnect(); } catch {}
  stream.getTracks().forEach((t) => t.stop());
  const rate = ctx.sampleRate;
  ctx.close().catch(() => {});
  $('#ask').classList.remove('on');
  $('#ask-label').textContent = UI[lang].ask;
  navigator.vibrate?.(30);
  if (!heard) { showQA('', UI[lang].notHeard); return; }
  const el = showQA('', UI[lang].thinking);
  try {
    const fd = new FormData();
    fd.append('audio', encodeWav(chunks, rate), 'question.wav');
    fd.append('id', id);
    fd.append('lang', lang);
    const r = await fetch('/api/ask-audio', { method: 'POST', body: fd });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'failed');
    el.who.textContent = d.question ? `${UI[lang].you}: “${d.question}”` : UI[lang].you;
    await speakAnswer(el, d.answer || UI[lang].notHeard);
  } catch {
    el.ans.textContent = UI[lang].noAnswer;
    $('#ask-form').hidden = false;
  }
}

$('#ask').addEventListener('click', () => {
  if (rec) { finishRecording(true); return; }
  stopAll();
  startRecording();
});
$('#ask-form').addEventListener('submit', (e) => { e.preventDefault(); const v = $('#ask-input').value; $('#ask-input').value = ''; ask(v); });

/* ------------- wiring ------------- */
$('#listen').addEventListener('click', () => play('tour'));
$('#facts').addEventListener('click', () => play('facts'));
$('#langs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-lang]');
  if (!b) return;
  const wasPlaying = playing === 'tour';
  stopAll();
  setLang(b.dataset.lang);
  if (wasPlaying) play('tour');
});
(async function boot() {
  try {
    const r = await fetch('/api/tiles/' + encodeURIComponent(id));
    if (!r.ok) throw new Error();
    tile = await r.json();
  } catch {
    setLang(lang || 'ms');
    $('#title').textContent = UI[lang].missing;
    $('#listen').disabled = true;
    return;
  }
  if (!lang || !LANGS[lang]) {
    const nav = (navigator.language || '').toLowerCase();
    lang = nav.startsWith('zh') ? 'zh' : nav.startsWith('ta') ? 'ta' : (tile.defaultLang || 'ms');
  }
  setLang(lang);
  const b = tile.braille?.text ? toUnicode(toCells(tile.braille.text).cells) : '';
  $('#brl').textContent = b;
  $('#foot').textContent = tile.approvedBy ? `Checked by ${tile.approvedBy}` : '';
  fetch(`/api/tiles/${id}/tap`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lang }) }).catch(() => {});
  navigator.vibrate?.([40, 80, 40]); // "ready" pattern for people who cannot see the screen
  $('#listen').focus({ preventScroll: true });
})();
