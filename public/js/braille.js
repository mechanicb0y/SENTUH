// Uncontracted (Grade 1) Braille for Bahasa Melayu and English titles, plus exact cell counting.
// Dots are numbered 1-2-3 down the left column, 4-5-6 down the right column.

const LETTERS = {
  a: [1], b: [1, 2], c: [1, 4], d: [1, 4, 5], e: [1, 5], f: [1, 2, 4], g: [1, 2, 4, 5], h: [1, 2, 5],
  i: [2, 4], j: [2, 4, 5], k: [1, 3], l: [1, 2, 3], m: [1, 3, 4], n: [1, 3, 4, 5], o: [1, 3, 5],
  p: [1, 2, 3, 4], q: [1, 2, 3, 4, 5], r: [1, 2, 3, 5], s: [2, 3, 4], t: [2, 3, 4, 5],
  u: [1, 3, 6], v: [1, 2, 3, 6], w: [2, 4, 5, 6], x: [1, 3, 4, 6], y: [1, 3, 4, 5, 6], z: [1, 3, 5, 6],
};
const DIGITS = { 1: 'a', 2: 'b', 3: 'c', 4: 'd', 5: 'e', 6: 'f', 7: 'g', 8: 'h', 9: 'i', 0: 'j' };
const PUNCT = { ',': [2], ';': [2, 3], ':': [2, 5], '.': [2, 5, 6], '!': [2, 3, 5], '?': [2, 3, 6], "'": [3], '-': [3, 6] };
const CAPITAL = [6];
const NUMBER = [3, 4, 5, 6];

/** Standard dimensions in mm (Marburg Medium, the common signage/print spec). */
export const SPEC = {
  dotDiameter: 1.5,
  dotPitch: 2.5,   // centre to centre inside one cell
  cellPitch: 6.0,  // same dot in neighbouring cells
  linePitch: 10.0, // same dot in neighbouring lines
};

const strip = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '');

/**
 * Converts text into a list of cells. Each cell = { dots: number[], label: string }.
 * Spaces are kept as empty cells because a reader needs them.
 */
export function toCells(text, { capitals = false } = {}) {
  const cells = [];
  const dropped = new Set();
  let inNumber = false;
  for (const raw of strip(String(text || ''))) {
    if (raw === ' ') { cells.push({ dots: [], label: ' ' }); inNumber = false; continue; }
    if (/[0-9]/.test(raw)) {
      if (!inNumber) { cells.push({ dots: NUMBER, label: '#' }); inNumber = true; }
      cells.push({ dots: LETTERS[DIGITS[raw]], label: raw });
      continue;
    }
    const lower = raw.toLowerCase();
    if (LETTERS[lower]) {
      // A letter a-j straight after a number would read as a digit: UEB uses dots 5-6 as the letter sign there.
      if (inNumber && 'abcdefghij'.includes(lower)) cells.push({ dots: [5, 6], label: ';' });
      inNumber = false;
      if (capitals && raw !== lower) cells.push({ dots: CAPITAL, label: '^' });
      cells.push({ dots: LETTERS[lower], label: raw });
      continue;
    }
    if (PUNCT[raw]) { inNumber = false; cells.push({ dots: PUNCT[raw], label: raw }); continue; }
    dropped.add(raw);
  }
  // Collapse leading/trailing/double spaces: they waste cells on a short strip
  const trimmed = [];
  for (const c of cells) {
    if (c.label === ' ' && (!trimmed.length || trimmed[trimmed.length - 1].label === ' ')) continue;
    trimmed.push(c);
  }
  while (trimmed.length && trimmed[trimmed.length - 1].label === ' ') trimmed.pop();
  return { cells: trimmed, dropped: [...dropped] };
}

/** Unicode braille string, handy for on-screen display. */
export function toUnicode(cells) {
  return cells.map((c) => {
    let code = 0x2800;
    for (const d of c.dots) code |= 1 << (d - 1);
    return String.fromCharCode(code);
  }).join('');
}

/** How many cells fit on one line of the given usable width. */
export function cellsPerLine(widthMm, spec = SPEC) {
  // The first cell needs dotPitch + one dot; every next cell adds cellPitch.
  const firstCell = spec.dotPitch + spec.dotDiameter;
  if (widthMm < firstCell) return 0;
  return 1 + Math.floor((widthMm - firstCell) / spec.cellPitch + 1e-9);
}

/** Splits cells into lines without breaking words when possible. */
export function layoutLines(cells, perLine, maxLines = 2) {
  const lines = [];
  let line = [];
  const words = [];
  let w = [];
  for (const c of cells) {
    if (c.label === ' ') { words.push(w); w = []; } else w.push(c);
  }
  if (w.length) words.push(w);
  for (const word of words) {
    const need = line.length ? line.length + 1 + word.length : word.length;
    if (need <= perLine) {
      if (line.length) line.push({ dots: [], label: ' ' });
      line.push(...word);
    } else if (word.length <= perLine) {
      if (line.length) lines.push(line);
      line = [...word];
    } else {
      // Word longer than a line: hard-break it
      let rest = [...word];
      if (line.length) { lines.push(line); line = []; }
      while (rest.length > perLine) { lines.push(rest.slice(0, perLine)); rest = rest.slice(perLine); }
      line = rest;
    }
  }
  if (line.length) lines.push(line);
  return { lines: lines.slice(0, maxLines), overflow: Math.max(0, lines.length - maxLines), totalLines: lines.length };
}

/** Dot centre positions in mm for one cell, origin at the top-left dot, y grows downwards. */
export function dotOffsets(dots, spec = SPEC) {
  return dots.map((d) => ({
    x: d <= 3 ? 0 : spec.dotPitch,
    y: ((d - 1) % 3) * spec.dotPitch,
  }));
}

export function countDots(cells) {
  return cells.reduce((n, c) => n + c.dots.length, 0);
}
