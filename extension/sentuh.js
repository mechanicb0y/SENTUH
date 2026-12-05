// Runs on the SENTUH Studio. Tells the page the helper is installed, passes the photos on to Hi3D,
// and hands the downloaded model back to the page.
document.documentElement.dataset.sentuhHelper = chrome.runtime.getManifest().version;

const toB64 = (buf) => {
  const bytes = new Uint8Array(buf); let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

window.addEventListener('message', (e) => {
  if (e.source !== window || e.data?.sentuh !== 'handoff') return;
  const { kind, photos } = e.data;
  chrome.runtime.sendMessage({
    type: 'handoff', kind,
    photos: (photos || []).slice(0, 4).map((p) => ({ name: p.name, type: p.type, b64: toB64(p.buf) })),
  });
});

// The model arrives from the background in pieces (messages have a size limit)
let incoming = null;
chrome.runtime.onMessage.addListener((m, _s, reply) => {
  if (m.type === 'model-start') incoming = { name: m.name, parts: [] };
  else if (m.type === 'model-part' && incoming) incoming.parts.push(m.b64);
  else if (m.type === 'model-end' && incoming) {
    const bin = atob(incoming.parts.join(''));
    const buf = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    window.postMessage({ sentuh: 'model', name: incoming.name, buf: buf.buffer }, location.origin, [buf.buffer]);
    incoming = null;
  } else if (m.type === 'note') window.postMessage({ sentuh: 'note', text: m.text }, location.origin);
  reply(true);
});
