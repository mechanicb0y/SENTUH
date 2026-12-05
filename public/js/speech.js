// Browser text-to-speech with sensible voice picking for Malaysia's four languages.
export const LANGS = {
  ms: { label: 'Bahasa Melayu', short: 'BM', tags: ['ms-MY', 'ms', 'id-ID', 'id'] },
  en: { label: 'English', short: 'EN', tags: ['en-MY', 'en-SG', 'en-GB', 'en-AU', 'en-US', 'en'] },
  zh: { label: '中文', short: '中文', tags: ['zh-CN', 'cmn-Hans-CN', 'zh-SG', 'zh-TW', 'zh'] },
  ta: { label: 'தமிழ்', short: 'தமிழ்', tags: ['ta-MY', 'ta-IN', 'ta-SG', 'ta'] },
};

let voices = [];
function refresh() { voices = window.speechSynthesis ? speechSynthesis.getVoices() : []; }
if (window.speechSynthesis) { refresh(); speechSynthesis.addEventListener?.('voiceschanged', refresh); }

export function voiceFor(lang) {
  refresh();
  const tags = LANGS[lang]?.tags || [lang];
  for (const t of tags) {
    const lower = t.toLowerCase();
    const exact = voices.filter((v) => v.lang.toLowerCase().replace('_', '-') === lower);
    if (exact.length) return exact.find((v) => /natural|google|online|neural/i.test(v.name)) || exact[0];
  }
  for (const t of tags) {
    const p = t.split('-')[0].toLowerCase();
    const v = voices.find((x) => x.lang.toLowerCase().startsWith(p));
    if (v) return v;
  }
  return null;
}

export function hasVoice(lang) { return Boolean(voiceFor(lang)); }

/** Speaks text, split into sentences (Chrome cuts long utterances). Resolves when finished or stopped. */
export function speak(text, lang, { rate = 0.92, onBoundary } = {}) {
  stop();
  if (!window.speechSynthesis || !text) return Promise.resolve(false);
  const voice = voiceFor(lang);
  const parts = String(text).match(/[^.!?。！？\n]+[.!?。！？]*\s*/g) || [text];
  return new Promise((resolve) => {
    let i = 0;
    const next = () => {
      if (i >= parts.length) return resolve(true);
      const u = new SpeechSynthesisUtterance(parts[i++].trim());
      u.lang = voice?.lang || LANGS[lang]?.tags[0] || lang;
      if (voice) u.voice = voice;
      u.rate = rate;
      u.onend = next;
      u.onerror = () => resolve(false);
      if (onBoundary) u.onboundary = onBoundary;
      speechSynthesis.speak(u);
    };
    next();
  });
}

export function stop() { if (window.speechSynthesis) speechSynthesis.cancel(); }

/** Rough spoken length so the tour stays near 30 seconds. */
export function spokenSeconds(text, lang) {
  const t = String(text || '').trim();
  if (!t) return { units: 0, seconds: 0, unit: lang === 'zh' ? 'characters' : 'words' };
  if (lang === 'zh') {
    const chars = (t.match(/[㐀-鿿]/g) || []).length;
    return { units: chars, seconds: Math.round(chars / 3.6), unit: 'characters' };
  }
  const words = t.split(/\s+/).filter(Boolean).length;
  const wps = lang === 'ta' ? 1.7 : lang === 'ms' ? 2.2 : 2.4;
  return { units: words, seconds: Math.round(words / wps), unit: 'words' };
}
