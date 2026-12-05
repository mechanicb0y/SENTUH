// Runs on hi3d.ai. When SENTUH has just sent a photo, put it into Hi3D's "Upload image" box.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function banner(html) {
  let b = document.getElementById('sentuh-helper-banner');
  if (!b) {
    b = document.createElement('div');
    b.id = 'sentuh-helper-banner';
    b.style.cssText = 'position:fixed;z-index:2147483647;left:50%;top:14px;transform:translateX(-50%);max-width:560px;padding:12px 18px;border-radius:12px;background:#1f5e4b;color:#fff;font:15px/1.4 system-ui,sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.4);cursor:pointer';
    b.title = 'Click to hide';
    b.onclick = () => b.remove();
    document.documentElement.appendChild(b);
  }
  b.innerHTML = '<b>SENTUH</b> · ' + html;
  clearTimeout(b._t); b._t = setTimeout(() => b.remove(), 15000);
}

function toFile(p) {
  const bin = atob(p.b64); const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return new File([u], p.name, { type: p.type || 'image/jpeg' });
}

/** The image input in Hi3D's upload box (hidden, but it is there). */
function findInput() {
  return [...document.querySelectorAll('input[type=file]')].find((i) => !i.accept || /image|jpe?g|png|webp/i.test(i.accept));
}
/** The visible upload box, to drop onto when there is no input. */
function findDropZone() {
  const cands = [...document.querySelectorAll('div,section,label')].filter((el) => /upload image|drag|drop/i.test(el.textContent || '') && el.getBoundingClientRect().width > 120);
  cands.sort((a, b) => (a.textContent.length - b.textContent.length));
  return cands[0] || null;
}

async function place(files) {
  for (let i = 0; i < 40; i++) {           // wait up to 20 s for the panel to appear
    const input = findInput();
    if (input) {
      const dt = new DataTransfer();
      files.forEach((f) => dt.items.add(f));
      input.files = dt.files;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    const zone = i > 6 && findDropZone();
    if (zone) {
      const dt = new DataTransfer();
      files.forEach((f) => dt.items.add(f));
      for (const t of ['dragenter', 'dragover', 'drop']) zone.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: dt }));
      return true;
    }
    await sleep(500);
  }
  return false;
}

(async () => {
  if (!/workspace/.test(location.pathname)) return;
  // SENTUH sends the photos a moment after it opens this tab: ask a few times
  let job = null;
  for (let i = 0; i < 6 && !job; i++) { job = await chrome.runtime.sendMessage({ type: 'take-photos' }); if (!job) await sleep(1000); }
  if (!job?.photos?.length) return;
  const files = job.photos.map(toFile);
  // Hi3D starts with Multi-view off and takes one image: give it the main photo
  const ok = await place([files[0]]);
  if (ok) banner(`Your photo is in. Pick the settings shown in SENTUH, press <b>Generate</b>, then the green <b>Download</b> button: the model goes straight back to SENTUH.`);
  else banner('Could not find the upload box. Drag the photo in from SENTUH, or use Upload.');
})();

// Background asks this page to read a model that Hi3D downloaded from an in-page link
chrome.runtime.onMessage.addListener((m, _s, reply) => {
  if (m.type !== 'read-blob') return;
  fetch(m.url).then((r) => r.arrayBuffer()).then((buf) => {
    const bytes = new Uint8Array(buf); let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    reply({ b64: btoa(s) });
  }).catch((e) => reply({ error: String(e) }));
  return true;
});
