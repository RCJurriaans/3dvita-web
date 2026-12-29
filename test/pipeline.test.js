import test from 'node:test';
import assert from 'node:assert/strict';

import { makeFrame, convertFrame, hueToNotes } from '../src/color.js';
import { Slic } from '../src/slic.js';
import { makeFeatures, extractFeatures, textureMap } from '../src/features.js';
import { mapVoices, position, voiceLevel, DEFAULTS, PARAMS, P_GAIN, P_OCTAVE, P_CUTOFF, P_NOISE, P_PULSE_RATE } from '../src/mapping.js';

const W = 160;
const H = 120;

function image(paint) {
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const [r, g, b] = paint(x, y);
      rgba.set([r, g, b, 255], (y * W + x) * 4);
    }
  }
  return rgba;
}

function run(rgba, depth = null, frames = 1) {
  const frame = makeFrame(W * H);
  const slic = new Slic(W, H, 20);
  const features = makeFeatures(slic.K);
  const texture = new Float32Array(W * H);
  const scratch = new Float32Array(W * H);
  const params = new Float32Array(slic.K * PARAMS);
  const positions = new Float32Array(slic.K * 3);
  let labels;
  for (let i = 0; i < frames; i++) {
    convertFrame(rgba, frame);
    labels = slic.step(frame.L, frame.A, frame.B);
    textureMap(frame.L, W, H, 2, scratch, texture);
    extractFeatures(features, frame, labels, texture, depth, W, H);
    mapVoices(features, W, H, DEFAULTS, params, positions);
  }
  return { slic, labels, features, params, positions };
}

test('hue bins follow table 4.1 of the thesis', () => {
  assert.deepEqual([...hueToNotes(0)], [1, 0, 0, 0, 0]);
  assert.deepEqual([...hueToNotes(120)], [0, 0, 1, 0, 0]);
  assert.deepEqual([...hueToNotes(230)], [0, 0, 0, 1, 0]);
  const orange = hueToNotes(30);
  assert.ok(Math.abs(orange[0] - 0.5) < 0.03 && Math.abs(orange[1] - 0.5) < 0.03);
  const nearRed = hueToNotes(358);
  assert.equal(nearRed[0], 1);
});

test('superpixels do not cross a colour edge', () => {
  const { labels, slic } = run(image((x) => (x < 80 ? [220, 30, 30] : [30, 30, 220])));
  const left = new Set();
  const right = new Set();
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) (x < 80 ? left : right).add(labels[y * W + x]);
  }
  for (const k of left) assert.ok(!right.has(k), `cluster ${k} is on both sides`);
  assert.equal(left.size + right.size, slic.K);
});

test('a red patch plays the red note and grey plays no note', () => {
  const { features, params } = run(image((x, y) => (x > 60 && x < 100 && y > 40 && y < 80 ? [230, 20, 20] : [128, 128, 128])));
  let red = -1;
  let grey = -1;
  for (let k = 0; k < features.K; k++) {
    if (features.chroma[k] > 0.7) red = k;
    if (features.chroma[k] < 0.01) grey = k;
  }
  assert.ok(red >= 0 && grey >= 0);
  assert.ok(params[red * PARAMS] > 0.9, 'red note on');
  for (let n = 1; n < 5; n++) assert.equal(params[red * PARAMS + n], 0);
  for (let n = 0; n < 5; n++) assert.equal(params[grey * PARAMS + n], 0);
  assert.ok(params[red * PARAMS + P_GAIN] > params[grey * PARAMS + P_GAIN] * 2, 'the odd one out is louder');
  assert.ok(params[red * PARAMS + P_CUTOFF] > params[grey * PARAMS + P_CUTOFF] * 8, 'saturated is brighter');
});

test('lightness moves the octave, texture adds noise', () => {
  const dark = run(image(() => [20, 40, 20])).params;
  const light = run(image(() => [200, 255, 200])).params;
  assert.ok(dark[P_OCTAVE] < -0.5);
  assert.ok(light[P_OCTAVE] > 0.5);

  let seed = 1;
  const noisy = run(image(() => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const v = seed >>> 24;
    return [v, v, v];
  })).params;
  const flat = run(image(() => [128, 128, 128])).params;
  assert.ok(noisy[P_NOISE] > flat[P_NOISE] + 0.3);
});

test('the centre of the image is straight ahead', () => {
  // The 2014 version put it about 31 degrees to the right.
  const p = position(W / 2, H / 2, 3, W, H, DEFAULTS, [0, 0, 0]);
  assert.ok(Math.abs(p[0]) < 1e-9 && Math.abs(p[1]) < 1e-9);
  assert.ok(Math.abs(p[2] + 3) < 1e-9, 'in front, at -z');
  const left = position(0, H / 2, 3, W, H, DEFAULTS, [0, 0, 0]);
  const right = position(W, H / 2, 3, W, H, DEFAULTS, [0, 0, 0]);
  assert.ok(left[0] < 0 && right[0] > 0);
  assert.ok(Math.abs(left[0] + right[0]) < 1e-9, 'symmetric');
  const top = position(W / 2, 0, 3, W, H, DEFAULTS, [0, 0, 0]);
  assert.ok(top[1] > 0, 'top of the image is up');
});

test('nearer patches pulse faster', () => {
  const depth = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) depth[y * W + x] = x < 80 ? 1 : 6;
  const { features, params } = run(image((x) => (x < 80 ? [220, 30, 30] : [30, 30, 220])), depth);
  for (let k = 0; k < features.K; k++) {
    const rate = params[k * PARAMS + P_PULSE_RATE];
    if (features.x[k] < 70) assert.ok(rate > 4, `near patch ${k} rate ${rate}`);
    if (features.x[k] > 90) assert.ok(rate < 1.5, `far patch ${k} rate ${rate}`);
  }
});

test('a still scene fades to the floor, nothing blows up', () => {
  const { params, positions } = run(image(() => [90, 120, 160]), null, 30);
  for (const v of params) assert.ok(Number.isFinite(v));
  for (const v of positions) assert.ok(Number.isFinite(v));
  const loudest = voiceLevel(20);
  for (let k = 0; k < 20; k++) assert.ok(params[k * PARAMS + P_GAIN] <= loudest * DEFAULTS.floor * 1.5);
});

test('experiment scoring', async () => {
  // experiment.js imports sources.js, which only touches the DOM when used.
  const { binomialTail, summarise } = await import('../src/experiment.js');
  assert.ok(Math.abs(binomialTail(0, 10, 0.5) - 1) < 1e-12);
  assert.ok(Math.abs(binomialTail(10, 10, 0.5) - 1 / 1024) < 1e-12);
  assert.ok(Math.abs(binomialTail(8, 10, 0.5) - 56 / 1024) < 1e-12);

  const trials = [];
  for (let i = 0; i < 10; i++) {
    trials.push({ inView: i >= 3, error: i >= 3 ? 10 : -80, seconds: 5, frames: 100, framesInView: 30 });
  }
  const s = summarise(trials);
  assert.equal(s.hits, 7);
  assert.ok(Math.abs(s.chance - 0.3) < 1e-12);
  assert.equal(s.firstHalf, 2);
  assert.equal(s.secondHalf, 5);
  assert.equal(s.meanError, 31);
});
