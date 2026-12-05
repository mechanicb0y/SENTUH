// Starts a free Cloudflare quick tunnel to this laptop (gives an https:// address, which phones
// need for the microphone in Ask) and writes the address into .env as PUBLIC_URL, so new NFC tags
// and QR codes use it. Keep this window open while you demo. Quick-tunnel addresses change every
// time, so tags written with an old address need writing again.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENV = path.join(ROOT, '.env');
const port = (fs.existsSync(ENV) && fs.readFileSync(ENV, 'utf8').match(/^PORT=(\d+)/m)?.[1]) || '3000';

const candidates = ['cloudflared', 'C:\Program Files (x86)\cloudflared\cloudflared.exe', 'C:\Program Files\cloudflared\cloudflared.exe'];
const exe = candidates.find((c) => c === 'cloudflared' || fs.existsSync(c));

function setPublicUrl(url) {
  let txt = fs.existsSync(ENV) ? fs.readFileSync(ENV, 'utf8') : '';
  txt = /^PUBLIC_URL=.*$/m.test(txt) ? txt.replace(/^PUBLIC_URL=.*$/m, 'PUBLIC_URL=' + url) : txt.replace(/\n?$/, '\nPUBLIC_URL=' + url + '\n');
  fs.writeFileSync(ENV, txt);
}

console.log(`\n  Starting an https tunnel to http://localhost:${port} …\n`);
const p = spawn(exe, ['tunnel', '--no-autoupdate', '--url', `http://localhost:${port}`], { stdio: ['ignore', 'pipe', 'pipe'] });
p.on('error', () => {
  console.log('  cloudflared is not installed. Install it with:\n    winget install --id Cloudflare.cloudflared\n  then run tunnel.bat again.\n');
  process.exit(1);
});
let found = false;
const onData = (buf) => {
  const s = String(buf);
  const m = s.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
  if (m && !found) {
    found = true;
    setPublicUrl(m[0]);
    console.log(`  Tunnel ready:  ${m[0]}`);
    console.log(`  Studio:        ${m[0]}/studio`);
    console.log(`  PUBLIC_URL in .env now points here (new NFC tags and QR codes use it).`);
    console.log('  Keep this window open. Close it to stop the tunnel.\n');
  }
  if (/ERR|error/i.test(s) && !/Retrying|INF/.test(s)) process.stdout.write('  ' + s.trim().split('\n').slice(-1)[0] + '\n');
};
p.stdout.on('data', onData);
p.stderr.on('data', onData);
p.on('exit', (code) => {
  console.log(`\n  The tunnel stopped (code ${code}). Run tunnel.bat again to get a new address.\n`);
  if (found) setPublicUrl('');
  process.exit(code || 0);
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => p.kill());
