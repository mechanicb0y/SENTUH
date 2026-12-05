// AI designer: vision model that names the subject and writes the touch content in 4 languages.
// Providers from .env (Gemini, OpenRouter, Claude, OpenAI) plus a local Ollama found automatically, tried in order.
import { env } from './env.js';

export const LANGS = ['ms', 'en', 'zh', 'ta'];

/* ---------------- Providers ----------------
 * Every configured provider is tried in order, so one failing (quota, outage, no internet) never stops the app:
 *   Gemini -> OpenRouter -> Claude -> OpenAI -> Ollama on this laptop (found automatically, works offline).
 * AI_PREFER=local in .env puts Ollama first (fully offline, slower).
 */
const OR_FREE = ['google/gemma-4-31b-it:free', 'google/gemma-4-26b-a4b-it:free', 'openrouter/free'];
const OLLAMA_PREF = [/^qwen3.5:4b/, /^qwen3.5/, /^gemma3/, /^qwen2.5vl/, /^llava/, /^llama3.2-vision/, /^llama3/];

let ollamaCache = { at: 0, models: [] };
/** Installed Ollama models (cached 30 s). Empty when Ollama is not running. */
export async function ollamaModels() {
  if (Date.now() - ollamaCache.at < 30_000) return ollamaCache.models;
  let models = [];
  try {
    const base = env().OLLAMA_URL || 'http://127.0.0.1:11434';
    const r = await fetch(base + '/api/tags', { signal: AbortSignal.timeout(1500) });
    const j = await r.json();
    models = (j.models || []).filter((m) => !(m.capabilities || []).includes('embedding') || (m.capabilities || []).includes('completion'))
      .filter((m) => !/embed/i.test(m.name))
      .map((m) => ({ name: m.name, vision: (m.capabilities || []).includes('vision') || /vision|vl|llava|gemma3|qwen3.5/i.test(m.name) }));
  } catch {}
  ollamaCache = { at: Date.now(), models };
  return models;
}
function pickOllama(models, needVision) {
  const e = env();
  const ok = models.filter((m) => !needVision || m.vision);
  if (e.OLLAMA_MODEL) { const m = models.find((x) => x.name === e.OLLAMA_MODEL); if (m && (!needVision || m.vision)) return m.name; }
  for (const re of OLLAMA_PREF) { const m = ok.find((x) => re.test(x.name)); if (m) return m.name; }
  return ok[0]?.name || null;
}

/** All usable providers, in the order they are tried. */
export async function providers({ vision = false } = {}) {
  const e = env();
  const list = [];
  if (e.GEMINI_API_KEY) list.push({ id: 'gemini', label: 'Gemini', model: e.GEMINI_MODEL || 'gemini-3.5-flash' });
  if (e.OPENROUTER_API_KEY) list.push({ id: 'openrouter', label: 'OpenRouter', model: e.OPENROUTER_MODEL || OR_FREE[0] });
  if (e.ANTHROPIC_API_KEY) list.push({ id: 'claude', label: 'Claude', model: e.ANTHROPIC_MODEL || 'claude-sonnet-5-5' });
  if (e.OPENAI_API_KEY) list.push({ id: 'openai', label: 'OpenAI', model: e.OPENAI_MODEL || 'gpt-4o-mini' });
  if (e.OLLAMA_DISABLE !== '1') {
    const m = pickOllama(await ollamaModels(), vision);
    if (m) {
      const p = { id: 'ollama', label: 'Ollama (local)', model: m };
      if (/^local/i.test(e.AI_PREFER || '')) list.unshift(p); else list.push(p);
    }
  }
  return list;
}
/** First provider (for status display). */
export async function provider() { return (await providers())[0] || null; }

/** Spoken answers must come back fast: think a little, not a lot. */
function quick(model) {
  if (/gemini-3/.test(model)) return { thinkingConfig: { thinkingLevel: 'low' } };
  if (/gemini-2\.5-flash/.test(model)) return { thinkingConfig: { thinkingBudget: 0 } };
  return {};
}

async function runChain(system, user, image, tag) {
  const list = await providers({ vision: Boolean(image) });
  if (!list.length) { const err = new Error('No AI provider configured'); err.status = 503; throw err; }
  let lastErr;
  for (const p of list) {
    try {
      const text = await run(p, system, user, image, tag === 'ask');
      if (!text) throw new Error('Empty answer');
      return { text, p };
    } catch (err) {
      lastErr = err;
      console.warn(`[ai] ${tag}: ${p.label} failed, trying next:`, String(err.message).slice(0, 140));
    }
  }
  throw lastErr;
}

const DESIGN_PROMPT = `You are the "AI designer" inside SENTUH, a Malaysian tool that turns a photo into a palm-sized 3D-printed touch tile for blind and low-vision people.
The tile is about 80 x 60 mm. The raised model of the subject sits on the LEFT, a raised "tap here" ring holding an NFC tag sits on the RIGHT, and a Braille title strip runs along the BOTTOM edge.

Look at the photo, pick the ONE main subject, and return ONLY a JSON object with exactly these keys:
{
  "subject": "short English name of the main subject",
  "category": "one of: animal, plant, food, building, landmark, object, vehicle, person, artwork, other",
  "braille_title": { "ms": "...", "en": "..." },
  "title": { "ms": "...", "en": "...", "zh": "...", "ta": "..." },
  "tour": { "ms": "...", "en": "...", "zh": "...", "ta": "..." },
  "facts": { "ms": ["...","...","..."], "en": ["...","...","..."], "zh": ["...","...","..."], "ta": ["...","...","..."] },
  "touch_tips": "one English sentence for the teacher about which features should be raised more so they are easy to feel",
  "confidence": 0.0
}
Rules:
- braille_title: 1 to 2 plain words, lowercase, no punctuation, at most 12 letters including spaces (it must fit one Braille line). ms = Bahasa Melayu, en = English.
- title: natural short title in Bahasa Melayu, English, Simplified Chinese and Tamil script.
- tour: a calm guided touch tour of about 30 seconds when spoken (60-80 words; for zh about 100 characters). Address the listener as "you" (ms: "anda"). Tell them where to move their fingers on the tile, from the overall outline to 2-3 distinct features, mention textures and size, and end by pointing to the Braille strip at the bottom. Never mention colours without also describing shape or texture.
- facts: 3 short true facts, one sentence each, suitable for children, with a Malaysian angle where it is true.
- Write each language natively, not word-for-word translation. Use Malaysian usage for ms.
- If you are unsure what the subject is, say so in subject and lower confidence.`;

function extractJson(text) {
  if (!text) throw new Error('Empty AI response');
  const s = text.indexOf('{');
  const e = text.lastIndexOf('}');
  if (s < 0 || e < 0) throw new Error('AI did not return JSON');
  return JSON.parse(text.slice(s, e + 1));
}

async function post(url, body, headers, timeout = 90_000) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeout) });
  const txt = await res.text();
  if (!res.ok) {
    let msg = txt;
    try { const j = JSON.parse(txt); msg = j.error?.message || j.error || j.message || txt; } catch {}
    throw new Error(`${res.status} ${String(msg).slice(0, 300)}`);
  }
  return JSON.parse(txt);
}

async function run(p, system, user, image, fast = false) {
  const e = env();
  const imgs = Array.isArray(image) ? image : image ? [image] : [];
  if (p.id === 'gemini') {
    const parts = [];
    for (const image of imgs) parts.push({ inline_data: { mime_type: image.mime, data: image.b64 } });
    parts.push({ text: user });
    // Busy models return 503: fall back through a chain of good vision models
    // Spoken answers start with the quickest model, a person is waiting with a finger on the tile
    const chain = [...new Set([...(fast ? ['gemini-3.1-flash-lite'] : []), p.model, 'gemini-3.5-flash', 'gemini-2.5-flash', 'gemini-3.1-flash-lite', 'gemini-flash-latest'])];
    let lastErr;
    for (const model of chain) {
      try {
        const j = await post(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          system_instruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts }],
          generationConfig: { temperature: 0.4, responseMimeType: 'application/json', ...(fast ? quick(model) : {}) },
        }, { 'x-goog-api-key': e.GEMINI_API_KEY }, fast ? 15_000 : 60_000);
        const text = j.candidates?.[0]?.content?.parts?.filter((x) => !x.thought).map((x) => x.text || '').join('') || '';
        if (text) return text;
        lastErr = new Error('Empty answer from ' + model);
      } catch (err) {
        lastErr = err;
        if (/^(400|401|403) /.test(err.message) && !/model/i.test(err.message)) throw err;
        console.warn('[ai] ' + model + ' failed, trying next:', err.message.slice(0, 120));
      }
    }
    throw lastErr;
  }
  if (p.id === 'claude') {
    const content = [];
    for (const image of imgs) content.push({ type: 'image', source: { type: 'base64', media_type: image.mime, data: image.b64 } });
    content.push({ type: 'text', text: user });
    const j = await post('https://api.anthropic.com/v1/messages', {
      model: p.model, max_tokens: 3000, system, messages: [{ role: 'user', content }],
    }, { 'x-api-key': e.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' });
    return j.content?.map((c) => c.text || '').join('') || '';
  }
  if (p.id === 'openai') {
    const content = [{ type: 'text', text: user }];
    for (const image of imgs) content.push({ type: 'image_url', image_url: { url: `data:${image.mime};base64,${image.b64}` } });
    const j = await post('https://api.openai.com/v1/chat/completions', {
      model: p.model, temperature: 0.4, response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: system }, { role: 'user', content }],
    }, { Authorization: 'Bearer ' + e.OPENAI_API_KEY });
    return j.choices?.[0]?.message?.content || '';
  }
  if (p.id === 'openrouter') {
    const content = [{ type: 'text', text: user }];
    for (const image of imgs) content.push({ type: 'image_url', image_url: { url: `data:${image.mime};base64,${image.b64}` } });
    // Free models are often rate-limited upstream, so walk a chain of them
    const chain = [...new Set([p.model, ...OR_FREE])];
    let lastErr;
    for (const model of chain) {
      try {
        const j = await post('https://openrouter.ai/api/v1/chat/completions', {
          model, temperature: 0.4, response_format: { type: 'json_object' },
          messages: [{ role: 'system', content: system }, { role: 'user', content }],
        }, { Authorization: 'Bearer ' + e.OPENROUTER_API_KEY, 'X-Title': 'SENTUH' }, image ? 150_000 : 45_000);
        if (j.error) throw new Error(`${j.error.code || ''} ${j.error.message || 'error'}`);
        const text = j.choices?.[0]?.message?.content || '';
        if (text) { p.model = model; return text; }
        lastErr = new Error('Empty answer from ' + model);
      } catch (err) { lastErr = err; console.warn("[ai] openrouter " + model + ": " + String(err.message).slice(0, 100)); if (/^(401|402|403) /.test(err.message)) throw err; }
    }
    throw lastErr;
  }
  if (p.id === 'ollama') {
    const j = await post(`${e.OLLAMA_URL || 'http://127.0.0.1:11434'}/api/chat`, {
      model: p.model, stream: false, format: 'json', think: false, keep_alive: '30m', options: { temperature: 0.4 },
      messages: [{ role: 'system', content: system }, { role: 'user', content: user, images: imgs.length ? imgs.slice(0, 2).map((i) => i.b64) : undefined }],
    }, {}, 240_000);
    return j.message?.content || '';
  }
  throw new Error('No AI provider');
}

function clean(d) {
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  const out = {
    subject: str(d.subject) || 'Unknown subject',
    category: str(d.category) || 'other',
    braille_title: { ms: str(d.braille_title?.ms).toLowerCase(), en: str(d.braille_title?.en).toLowerCase() },
    title: {}, tour: {}, facts: {},
    touch_tips: str(d.touch_tips),
    confidence: Number(d.confidence) || 0,
  };
  for (const l of LANGS) {
    out.title[l] = str(d.title?.[l]);
    out.tour[l] = str(d.tour?.[l]);
    const f = Array.isArray(d.facts?.[l]) ? d.facts[l] : [];
    out.facts[l] = [0, 1, 2].map((i) => str(f[i]));
  }
  return out;
}

/** photos = [{ buf, mime }], the first one is the main photo; extra ones are other views of the same subject. */
export async function design(photos) {
  const images = photos.slice(0, 8).map((f) => ({ mime: f.mime || 'image/jpeg', b64: f.buf.toString('base64') }));
  const user = images.length > 1
    ? `Here are ${images.length} photos of the same subject from different views. The FIRST photo is the one the tile is made from. Use the others to understand the subject better. Design the touch tile content. Return JSON only.`
    : 'Design the touch tile content for this photo. Return JSON only.';
  const { text, p } = await runChain(DESIGN_PROMPT, user, images, 'design');
  return { provider: p.label, model: p.model, ...clean(extractJson(text)) };
}

const LANG_NAME = { ms: 'Bahasa Melayu', en: 'English', zh: 'Simplified Chinese', ta: 'Tamil' };

export async function ask(tile, question, lang) {
  const sys = `You answer spoken questions from a blind or low-vision person who is touching a 3D-printed tile of "${tile.subject}".
Known content (approved by a teacher): title: ${JSON.stringify(tile.title)}; tour: ${JSON.stringify(tile.tour?.en || '')}; facts: ${JSON.stringify(tile.facts?.en || [])}.
Answer in ${LANG_NAME[lang] || 'English'} only, in at most 3 short spoken sentences, warm and simple, no lists, no markdown. If the question is about the tile itself, describe shapes and where to touch. If you do not know, say so honestly.
Return JSON: {"answer":"..."}`;
  const { text } = await runChain(sys, question, null, 'ask');
  try { return extractJson(text).answer; } catch { return text.trim(); }
}

/* ---------------- Natural voices (Gemini TTS) ---------------- */
// The text is sent on its own, with no English instruction, so every word spoken is in the tile's language.
// Free-tier keys allow only a few TTS requests per model per day, so we walk a chain of TTS models
// and remember which ones are out of quota until tomorrow.
export function ttsAvailable() { return Boolean(env().GEMINI_API_KEY); }

const TTS_CHAIN = ['gemini-3.8-flash-tts', 'gemini-3.1-flash-tts-preview', 'gemini-3.8-flash-lite-tts', 'gemini-2.5-flash-preview-tts'];
const exhausted = new Map(); // model -> time it is usable again

function pcmToWav(pcm, rate = 24000) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/** Returns a WAV buffer of the text spoken in its own language, or throws. */
export async function speak(text, lang) {
  const e = env();
  if (!e.GEMINI_API_KEY) throw new Error('No Gemini key for voices');
  const chain = [...new Set([e.GEMINI_TTS_MODEL, ...TTS_CHAIN].filter(Boolean))];
  let lastErr = new Error('All voice models are out of quota for today');
  for (const model of chain) {
    if ((exhausted.get(model) || 0) > Date.now()) continue;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const j = await post(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          contents: [{ parts: [{ text }] }],
          generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: e.GEMINI_VOICE || 'Sulafat' } } } },
        }, { 'x-goog-api-key': e.GEMINI_API_KEY }, 120_000);
        const part = j.candidates?.[0]?.content?.parts?.find((p) => p.inlineData || p.inline_data);
        const inl = part?.inlineData || part?.inline_data;
        if (!inl?.data) throw new Error('No audio returned');
        const buf = Buffer.from(inl.data, 'base64');
        const mime = inl.mimeType || inl.mime_type || '';
        if (/wav/i.test(mime) || buf.slice(0, 4).toString() === 'RIFF') return buf;
        const rate = Number((mime.match(/rate=(\d+)/) || [])[1]) || 24000;
        return pcmToWav(buf, rate);
      } catch (err) {
        lastErr = err;
        if (/^429 /.test(err.message)) {
          const m = err.message.match(/retry in (?:(\d+)h)?(?:(\d+)m)?/i);
          const ms = m ? ((+m[1] || 0) * 3600 + (+m[2] || 0) * 60) * 1000 : 3600_000;
          exhausted.set(model, Date.now() + Math.max(60_000, ms));
          console.warn(`[tts] ${model} out of quota, trying the next voice model`);
          break;
        }
      }
    }
  }
  throw lastErr;
}

/** Spoken question (WAV) -> { question, answer } in the chosen language. */
export async function askAudio(tile, audioBuf, mime, lang) {
  const e = env();
  if (!e.GEMINI_API_KEY) return null;
  const sys = `A blind or low-vision person is touching a 3D-printed tile of "${tile.subject}" and asked a question out loud.
Known content (approved by a teacher): title: ${JSON.stringify(tile.title)}; tour: ${JSON.stringify(tile.tour?.en || '')}; facts: ${JSON.stringify(tile.facts?.en || [])}.
1. Transcribe the spoken question exactly, in the language it was spoken (expected: ${LANG_NAME[lang] || 'any'}).
2. Answer it in ${LANG_NAME[lang] || 'the same language'} only, in at most 3 short spoken sentences, warm and simple, no lists or markdown. If it is about the tile, describe shapes and where to touch. If you do not know, say so honestly.
If the audio has no clear question, set question to "" and answer with a short friendly request to ask again, in ${LANG_NAME[lang] || 'the same language'}.
Return JSON only: {"question":"...","answer":"..."}`;
  const chain = ['gemini-3.1-flash-lite', ...new Set([e.GEMINI_MODEL || 'gemini-3.5-flash', 'gemini-3.5-flash', 'gemini-2.5-flash'])];
  let lastErr;
  for (const model of chain) {
    try {
      const j = await post(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        system_instruction: { parts: [{ text: sys }] },
        contents: [{ role: 'user', parts: [{ inline_data: { mime_type: mime || 'audio/wav', data: audioBuf.toString('base64') } }, { text: 'Here is the spoken question.' }] }],
        generationConfig: { temperature: 0.3, responseMimeType: 'application/json', ...quick(model) },
      }, { 'x-goog-api-key': e.GEMINI_API_KEY }, 20_000);
      const text = j.candidates?.[0]?.content?.parts?.filter((x) => !x.thought).map((x) => x.text || '').join('') || '';
      const out = extractJson(text);
      return { question: String(out.question || ''), answer: String(out.answer || '') };
    } catch (err) { lastErr = err; console.warn('[askAudio]', model, err.message.slice(0, 120)); }
  }
  throw lastErr;
}
