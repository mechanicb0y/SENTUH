// Reads .env from the project folder only. System-wide variables are ignored on purpose,
// so keys never leak in from other tools on this laptop. Without a .env (on a web host) it reads SENTUH's own variables.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parse(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i < 0) continue;
    const key = line.slice(0, i).trim();
    let val = line.slice(i + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    out[key] = val;
  }
  return out;
}

const HOST_KEYS = /^(HI3D_|GEMINI_|OPENROUTER_|ANTHROPIC_|OPENAI_|OLLAMA_|AI_PREFER$|PORT$|PUBLIC_URL$|RENDER_EXTERNAL_URL$)/;

const PLACEHOLDER = /^\s*(paste|your|changeme|xxx|todo)/i;

let cache = null;
let mtime = 0;

/** Returns the current .env values. Re-reads the file when it changes, so keys can be added without a restart. */
export function env() {
  const file = path.join(ROOT, '.env');
  try {
    const st = fs.statSync(file);
    if (!cache || st.mtimeMs !== mtime) {
      cache = parse(fs.readFileSync(file, 'utf8'));
      mtime = st.mtimeMs;
    }
  } catch {
    // No .env file: we are on a host (Render etc.), where keys are set as environment variables.
    // Only SENTUH's own settings are read, never anything else in the environment.
    // A placeholder left in a key field ("paste-key-here", "your-key") counts as no key.
    cache = cache || Object.fromEntries(Object.entries(process.env).filter(([k, v]) => HOST_KEYS.test(k) && v && !PLACEHOLDER.test(v)));
  }
  return cache;
}
