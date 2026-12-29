// Colour conversion for one frame.
//
// OKLab (scaled to 0..100) is used for clustering, because Euclidean distance
// in it is perceptually meaningful. HSV is kept next to it because the thesis
// defines its colour bins on HSV hue.

export const NOTE_COUNT = 5;

const LINEAR = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  LINEAR[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function makeFrame(n) {
  return {
    n,
    L: new Float32Array(n),
    A: new Float32Array(n),
    B: new Float32Array(n),
    H: new Uint16Array(n), // hue in whole degrees, 0..359
    S: new Float32Array(n),
    V: new Float32Array(n),
  };
}

export function convertFrame(rgba, frame) {
  const { n, L, A, B, H, S, V } = frame;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const r8 = rgba[p];
    const g8 = rgba[p + 1];
    const b8 = rgba[p + 2];

    const r = LINEAR[r8];
    const g = LINEAR[g8];
    const b = LINEAR[b8];
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    L[i] = 100 * (0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s);
    A[i] = 100 * (1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s);
    B[i] = 100 * (0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s);

    const max = r8 > g8 ? (r8 > b8 ? r8 : b8) : g8 > b8 ? g8 : b8;
    const min = r8 < g8 ? (r8 < b8 ? r8 : b8) : g8 < b8 ? g8 : b8;
    const delta = max - min;
    let h = 0;
    if (delta > 0) {
      if (max === r8) h = ((g8 - b8) / delta) % 6;
      else if (max === g8) h = (b8 - r8) / delta + 2;
      else h = (r8 - g8) / delta + 4;
      h *= 60;
      if (h < 0) h += 360;
    }
    H[i] = h >= 359.5 ? 0 : Math.round(h);
    S[i] = max === 0 ? 0 : delta / max;
    V[i] = max / 255;
  }
}

// Hue plateaus from table 4.1 of the thesis. Between two plateaus the vote is
// blended linearly, so orange (30) is half red and half yellow.
const PLATEAUS = [
  { start: -5, end: 10, note: 0 }, // red
  { start: 51, end: 60, note: 1 }, // yellow
  { start: 81, end: 140, note: 2 }, // green
  { start: 221, end: 240, note: 3 }, // blue
  { start: 331, end: 345, note: 4 }, // pink
  { start: 355, end: 370, note: 0 }, // red again, hue wraps around
];

export const HUE_NOTE_A = new Uint8Array(360);
export const HUE_NOTE_B = new Uint8Array(360);
export const HUE_BLEND = new Float32Array(360); // share that goes to note B

for (let h = 0; h < 360; h++) {
  for (let j = 0; j < PLATEAUS.length; j++) {
    const here = PLATEAUS[j];
    if (h >= here.start && h <= here.end) {
      HUE_NOTE_A[h] = here.note;
      HUE_NOTE_B[h] = here.note;
      HUE_BLEND[h] = 0;
      break;
    }
    const next = PLATEAUS[j + 1];
    if (next && h > here.end && h < next.start) {
      HUE_NOTE_A[h] = here.note;
      HUE_NOTE_B[h] = next.note;
      HUE_BLEND[h] = (h - here.end) / (next.start - here.end);
      break;
    }
  }
}

export function hueToNotes(hue) {
  const h = ((Math.round(hue) % 360) + 360) % 360;
  const out = new Float32Array(NOTE_COUNT);
  out[HUE_NOTE_A[h]] += 1 - HUE_BLEND[h];
  out[HUE_NOTE_B[h]] += HUE_BLEND[h];
  return out;
}
