// Camera movement, merged patches and the overall level.

import test from 'node:test';
import assert from 'node:assert/strict';

import { makeFrame, convertFrame } from '../src/color.js';
import { Slic } from '../src/slic.js';
import { makeFeatures, extractFeatures, textureMap } from '../src/features.js';
import { mapVoices, distanceGain, DEFAULTS, PARAMS, P_GAIN, NEAR, FAR } from '../src/mapping.js';
import { EgoMotion } from '../src/motion.js';
import { makeGroups, groupPatches } from '../src/groups.js';

const W = 160;
const H = 120;

// A room with things in it, wider than the view, so the camera can pan.
function world(x, y) {
  const shade = 20 * Math.sin(x / 9) * Math.cos(y / 11);
  if (x > 60 && x < 95 && y > 30 && y < 80) return [200 + shade, 40, 40];
  if (x > 150 && x < 190 && y > 50 && y < 100) return [40, 60, 200 + shade];
  if (y > 95) return [90 + shade, 80, 60];
  return [130 + shade, 135 + shade, 140 + shade];
}

function view(offsetX, offsetY = 0, extra = null) {
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const [r, g, b] = (extra && extra(x, y)) || world(x + offsetX, y + offsetY);
      rgba.set([r, g, b, 255], (y * W + x) * 4);
    }
  }
  return rgba;
}

function makePipeline(superpixels = 20) {
  const slic = new Slic(W, H, superpixels);
  return {
    slic,
    frame: makeFrame(W * H),
    features: makeFeatures(slic.K),
    motion: new EgoMotion(W, H),
    groups: makeGroups(slic.K),
    level: { scale: 0 },
    texture: new Float32Array(W * H),
    scratch: new Float32Array(W * H),
    params: new Float32Array(slic.K * PARAMS),
    positions: new Float32Array(slic.K * 3),
  };
}

function step(p, rgba, { compensate = true, merge = DEFAULTS.merge, depth = null } = {}) {
  convertFrame(rgba, p.frame);
  let nearness = null;
  if (depth) {
    nearness = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) nearness[i] = ((1 / depth[i] - 1 / FAR) / (1 / NEAR - 1 / FAR)) * 100;
  }
  const labels = p.slic.step(p.frame.L, p.frame.A, p.frame.B, nearness);
  textureMap(p.frame.L, W, H, 2, p.scratch, p.texture);
  const residual = p.motion.step(p.frame.L, p.frame.A, p.frame.B);
  extractFeatures(p.features, p.frame, labels, p.texture, depth, W, H, compensate ? residual : null);
  const voices = groupPatches(p.features, labels, W, H, merge, p.groups);
  mapVoices(voices, W, H, { ...DEFAULTS, merge }, p.params, p.positions, p.level);
  return { labels, voices };
}

function totalChange(p) {
  let sum = 0;
  for (let k = 0; k < p.features.K; k++) sum += p.features.change[k];
  return sum;
}

test('the shift of the camera is found', () => {
  const motion = new EgoMotion(W, H);
  const frame = makeFrame(W * H);
  convertFrame(view(20), frame);
  motion.step(frame.L, frame.A, frame.B);
  for (const [dx, dy] of [[7, 0], [-5, 3], [0, -4], [14, 2]]) {
    convertFrame(view(20 + dx, dy), frame);
    motion.step(frame.L, frame.A, frame.B);
    // This frame at x shows what the previous one had at x + dx.
    assert.deepEqual([motion.dx, motion.dy], [dx, dy]);
    // And back to where it was, for the next round.
    convertFrame(view(20), frame);
    motion.step(frame.L, frame.A, frame.B);
    assert.deepEqual([motion.dx, motion.dy], [-dx || 0, -dy || 0]);
  }
});

test('panning the camera is not heard as change', () => {
  const plain = makePipeline();
  const smart = makePipeline();
  let plainChange = 0;
  let smartChange = 0;
  for (let i = 0; i < 20; i++) {
    const rgba = view(i * 4);
    step(plain, rgba, { compensate: false });
    step(smart, rgba);
    if (i > 2) {
      plainChange += totalChange(plain);
      smartChange += totalChange(smart);
    }
  }
  assert.ok(plainChange > 50, `without compensation a pan is a lot of change (${plainChange.toFixed(1)})`);
  assert.ok(smartChange < plainChange * 0.1, `with it almost none is left (${smartChange.toFixed(1)} of ${plainChange.toFixed(1)})`);
});

test('something that moves while the camera pans is still heard', () => {
  const p = makePipeline();
  let ballChange = 0;
  let restChange = 0;
  for (let i = 0; i < 20; i++) {
    // A green ball that moves the other way than the picture does.
    const bx = 40 + i * 3;
    const ball = (x, y) => ((x - bx) ** 2 + (y - 40) ** 2 < 100 ? [40, 200, 60] : null);
    const { labels } = step(p, view(i * 4, 0, ball));
    if (i < 3) continue;
    const at = labels[40 * W + bx];
    for (let k = 0; k < p.features.K; k++) {
      if (k === at) ballChange += p.features.change[k];
      else restChange += p.features.change[k] / (p.features.K - 1);
    }
  }
  assert.ok(ballChange > restChange * 8, `ball ${ballChange.toFixed(1)}, average other patch ${restChange.toFixed(1)}`);
});

test('patches of one surface play as one voice', () => {
  const rgba = view(0, 0, (x) => (x < 80 ? [200, 40, 40] : [40, 60, 200]));
  const separate = makePipeline();
  const merged = makePipeline();
  let a;
  let b;
  for (let i = 0; i < 5; i++) {
    a = step(separate, rgba, { merge: 0 });
    b = step(merged, rgba);
  }
  assert.equal(separate.groups.count, separate.slic.K);
  assert.equal(merged.groups.count, 2);

  // One voice per half, in the middle of its half.
  const leaders = [];
  for (let k = 0; k < merged.slic.K; k++) if (b.voices.count[k] > 0) leaders.push(k);
  leaders.sort((p, q) => b.voices.x[p] - b.voices.x[q]);
  assert.ok(Math.abs(b.voices.x[leaders[0]] - 39.5) < 3);
  assert.ok(Math.abs(b.voices.x[leaders[1]] - 119.5) < 3);
  assert.ok(Math.abs(b.voices.y[leaders[0]] - 59.5) < 3);
  assert.equal(b.voices.count[leaders[0]] + b.voices.count[leaders[1]], W * H);
  assert.equal(a.voices.count.reduce((s, v) => s + v, 0), W * H);

  // The others are silent.
  let playing = 0;
  for (let k = 0; k < merged.slic.K; k++) if (merged.params[k * PARAMS + P_GAIN] > 0) playing++;
  assert.equal(playing, 2);
});

test('the same colour at another distance is another voice', () => {
  const rgba = view(0, 0, () => [200, 40, 40]);
  const depth = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) depth[y * W + x] = x < 80 ? 1 : 5;
  const flat = makePipeline();
  const deep = makePipeline();
  for (let i = 0; i < 5; i++) {
    step(flat, rgba);
    step(deep, rgba, { depth });
  }
  assert.equal(flat.groups.count, 1);
  assert.equal(deep.groups.count, 2);
});

test('a group keeps the same voice from frame to frame', () => {
  const p = makePipeline();
  let first = null;
  for (let i = 0; i < 40; i++) {
    // The red half grows and shrinks a little.
    const edge = 80 + Math.round(6 * Math.sin(i / 3));
    const { voices, labels } = step(p, view(0, 0, (x) => (x < edge ? [200, 40, 40] : [40, 60, 200])));
    if (i < 5) continue;
    const leader = p.groups.leader[labels[60 * W + 20]];
    if (first === null) first = leader;
    assert.equal(leader, first, `frame ${i}`);
    assert.ok(voices.count[leader] > 0);
  }
});

function heard(p) {
  let power = 0;
  for (let k = 0; k < p.slic.K; k++) {
    const distance = Math.hypot(p.positions[k * 3], p.positions[k * 3 + 1], p.positions[k * 3 + 2]);
    const g = p.params[k * PARAMS + P_GAIN] * distanceGain(distance);
    power += g * g;
  }
  return Math.sqrt(power);
}

test('a busy scene is not louder than a simple one', () => {
  const scenes = {
    empty: () => [128, 128, 128],
    oneThing: (x, y) => ((x - 80) ** 2 + (y - 60) ** 2 < 300 ? [220, 30, 30] : [128, 128, 128]),
    busy: (x, y) => {
      const c = Math.floor(x / 16) + Math.floor(y / 15) * 3;
      return [(c * 97) % 256, (c * 57) % 256, (c * 181) % 256];
    },
  };
  const level = {};
  for (const [name, paint] of Object.entries(scenes)) {
    for (const superpixels of [20, 63]) {
      const p = makePipeline(superpixels);
      for (let i = 0; i < 60; i++) step(p, view(0, 0, paint), { merge: name === 'busy' ? 0 : DEFAULTS.merge });
      level[`${name} ${superpixels}`] = heard(p);
    }
  }
  const values = Object.values(level);
  const text = JSON.stringify(level, (k, v) => (typeof v === 'number' ? Number(v.toFixed(3)) : v));
  // Never above the target, and nothing is more than twice as quiet as it.
  for (const v of values) assert.ok(v <= DEFAULTS.loudness * 1.01, text);
  assert.ok(Math.min(...values) >= DEFAULTS.loudness * 0.45, text);
  assert.ok(Math.abs(level['busy 20'] - level['busy 63']) < 0.01, text);
});

test('a scene that suddenly gets busy is turned down within a few frames', () => {
  const p = makePipeline(63);
  for (let i = 0; i < 30; i++) step(p, view(0, 0, () => [128, 128, 128]));
  const busy = (x, y) => {
    const c = Math.floor(x / 16) + Math.floor(y / 15) * 3;
    return [(c * 97) % 256, (c * 57) % 256, (c * 181) % 256];
  };
  const levels = [];
  for (let i = 0; i < 6; i++) {
    step(p, view(0, 0, busy), { merge: 0 });
    levels.push(heard(p));
  }
  assert.ok(levels[5] <= DEFAULTS.loudness * 1.05, levels.map((v) => v.toFixed(2)).join(' '));
});
