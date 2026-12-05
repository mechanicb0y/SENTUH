import { mountPins } from './pins.js';
import { buildTile } from './tile3d.js';
import { createViewer, FILAMENT_COLORS } from './viewer.js';
import { reliefFromPhoto, heightfieldGeometry } from './relief.js';
import { toCells, dotOffsets, SPEC } from './braille.js';

mountPins(document.getElementById('pins'), {
  words: ['sentuh', 'lihat', 'rasa', 'dengar'],
  wordArea: (w, h) => (w > 900 ? { x: 0, y: h * 0.62, w: w * 0.5, h: h * 0.36 } : { x: 0, y: h * 0.7, w, h: h * 0.28 }),
});

// Braille dots on the diagram, drawn to scale from the real spec
(function drawDiagramBraille() {
  const g = document.getElementById('brl-dots');
  if (!g) return;
  const { cells } = toCells('bunga raya');
  const k = 312 / 72; // svg px per mm (tile usable width 72 mm drawn ~312px)
  cells.forEach((c, ci) => {
    for (const d of dotOffsets(c.dots)) {
      const el = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      el.setAttribute('cx', (45 + (SPEC.dotDiameter / 2 + ci * SPEC.cellPitch + d.x) * k).toFixed(1));
      el.setAttribute('cy', (244 + d.y * k).toFixed(1));
      el.setAttribute('r', (SPEC.dotDiameter / 2 * k).toFixed(1));
      g.appendChild(el);
    }
  });
})();

// Live 3D tile in the hero, built by the same engine as the Studio
(async function hero() {
  const host = document.getElementById('stage');
  if (!host) return;
  try {
    const viewer = createViewer(host, { autoRotate: true, bed: false });
    viewer.setColor(FILAMENT_COLORS.clay.hex);
    const hm = await reliefFromPhoto('/img/bunga-raya.svg', { detail: 0.45, res: 150 });
    const geometry = heightfieldGeometry(hm, 50);
    const tile = buildTile({ braille: 'bunga raya', modelMaxHeight: 5 }, { geometry, kind: 'local' });
    viewer.setTile(tile, { refit: true, zoom: innerWidth < 900 ? 1.05 : 1.3 });
    viewer.controls.minDistance = 70;
    host.addEventListener('pointerdown', () => { viewer.controls.autoRotate = false; }, { once: true });
  } catch (e) {
    console.warn('3D preview unavailable', e);
    host.classList.add('no-3d');
  }
})();

// Point "Hear a tile" at the newest saved tile when there is one
fetch('/api/tiles').then((r) => r.json()).then((list) => {
  if (Array.isArray(list) && list.length) document.getElementById('hear-demo').href = '/t/' + list[0].id;
}).catch(() => {});

// Gentle entrance for sections
const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: 0.12 });
document.querySelectorAll('.section-head, .process li, .anatomy-grid, .stat, .why-answer').forEach((el, i) => {
  el.classList.add('reveal');
  el.style.transitionDelay = (i % 4) * 70 + 'ms';
  io.observe(el);
});
