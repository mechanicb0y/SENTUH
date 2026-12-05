// SENTUH Hi3D helper: remembers the photos SENTUH sent, gives them to the Hi3D tab once,
// and when a 3D model is downloaded from Hi3D, sends it to the SENTUH tab and brings that tab forward.
const MESH = /\.(stl|glb|gltf|obj|fbx|3mf|zip|ply)$/i;
const FRESH = 2 * 60 * 60 * 1000;   // a hand-off stays open for two hours

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  (async () => {
    if (m.type === 'handoff') {
      await chrome.storage.local.set({ job: { kind: m.kind, photos: m.photos, multi: m.photos.length > 1, tabId: sender.tab?.id, at: Date.now(), taken: false } });
      reply(true);
    } else if (m.type === 'take-photos') {
      const { job } = await chrome.storage.local.get('job');
      if (!job || job.taken || Date.now() - job.at > FRESH) return reply(null);
      job.taken = true;
      await chrome.storage.local.set({ job });
      reply(job);
    }
  })();
  return true;
});

async function sentuhTab(job) {
  if (job?.tabId) { try { return await chrome.tabs.get(job.tabId); } catch {} }
  const tabs = await chrome.tabs.query({ url: ['https://sentuh-app.onrender.com/studio*', 'https://sentuh.onrender.com/studio*', 'http://localhost/studio*', 'http://127.0.0.1/studio*'] });
  return tabs[0] || null;
}

const toB64 = (buf) => {
  const bytes = new Uint8Array(buf); let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

async function readDownload(item) {
  const url = item.finalUrl || item.url;
  if (url.startsWith('blob:')) {
    // only the Hi3D page can read its own in-page link
    const tabs = await chrome.tabs.query({ url: ['https://www.hi3d.ai/*', 'https://hi3d.ai/*'] });
    for (const t of tabs) {
      try { const r = await chrome.tabs.sendMessage(t.id, { type: 'read-blob', url }); if (r?.b64) return r.b64; } catch {}
    }
    throw new Error('Could not read the model from Hi3D');
  }
  const res = await fetch(url, { credentials: 'include' });
  if (!res.ok) throw new Error('Download link answered ' + res.status);
  return toB64(await res.arrayBuffer());
}

const seen = new Set();
chrome.downloads.onChanged.addListener(async (d) => {
  if (d.state?.current !== 'complete' || seen.has(d.id)) return;
  const [item] = await chrome.downloads.search({ id: d.id });
  if (!item || !MESH.test(item.filename)) return;
  const fromHi3d = /hi3d\.ai/.test(item.referrer || '') || /hi3d/i.test(item.url) || /hi3d/i.test(item.finalUrl || '');
  const { job } = await chrome.storage.local.get('job');
  const recent = job && Date.now() - job.at < FRESH;
  if (!fromHi3d && !recent) return;
  seen.add(d.id);
  const tab = await sentuhTab(job);
  if (!tab) return;
  const name = item.filename.split(/[\\/]/).pop();
  try {
    const b64 = await readDownload(item);
    await chrome.tabs.sendMessage(tab.id, { type: 'model-start', name });
    const PART = 4 * 1024 * 1024;
    for (let i = 0; i < b64.length; i += PART) await chrome.tabs.sendMessage(tab.id, { type: 'model-part', b64: b64.slice(i, i + PART) });
    await chrome.tabs.sendMessage(tab.id, { type: 'model-end' });
  } catch (e) {
    try { await chrome.tabs.sendMessage(tab.id, { type: 'note', text: `The helper could not bring ${name} back (${e.message}). Drop the file from your Downloads on the card.` }); } catch {}
  }
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
});
