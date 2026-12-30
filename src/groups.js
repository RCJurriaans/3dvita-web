// One voice per thing, not one per superpixel.
//
// A red wall is eight superpixels. Eight voices playing the same note from
// eight directions say nothing more than one voice in the middle, and they
// drown out the rest. So neighbouring superpixels that look the same and sit
// at the same distance are joined, and the group plays as one voice.
//
// A group needs a voice that stays the same from frame to frame. One member
// is the leader and plays for the whole group, the others are silent. The
// leader keeps the job for as long as it is in the group.

import { NOTE_COUNT } from './color.js';
import { makeFeatures } from './features.js';
import { NEAR, FAR } from './mapping.js';

const DEPTH_STEP = 15; // on the 0..100 nearness scale
const STICKY = 1.3; // patches that were together stay together a bit longer
// The merge slider is a colour distance. These turn it into the matching
// limits for the colour votes (0..1 per pixel) and the texture.
const VOTES_PER_COLOUR = 0.004;
const TEXTURE_PER_COLOUR = 0.2;

export function makeGroups(K) {
  return {
    K,
    parent: new Int16Array(K),
    leader: new Int16Array(K), // per superpixel: the superpixel that plays for it
    previous: new Int16Array(K).fill(-1),
    rootLeader: new Int16Array(K),
    wasLeader: new Uint8Array(K),
    touches: new Uint8Array(K * K),
    nearness: new Float32Array(K),
    count: 0, // how many groups there are
    features: makeFeatures(K),
  };
}

function find(parent, k) {
  while (parent[k] !== k) {
    parent[k] = parent[parent[k]];
    k = parent[k];
  }
  return k;
}

// f: features per superpixel. threshold: colour distance (OKLab x 100) under
// which two neighbours are the same thing; 0 turns grouping off.
// Returns g.features: the same layout as f, but only leaders have pixels.
export function groupPatches(f, labels, width, height, threshold, g) {
  const { K } = f;
  const { parent, leader, previous, rootLeader, wasLeader, touches, nearness } = g;
  const out = g.features;

  // Who touches who.
  touches.fill(0);
  if (threshold > 0) {
    for (let y = 0; y < height; y++) {
      let i = y * width;
      for (let x = 0; x < width; x++, i++) {
        const a = labels[i];
        if (x + 1 < width) {
          const b = labels[i + 1];
          if (a !== b) touches[a < b ? a * K + b : b * K + a] = 1;
        }
        if (y + 1 < height) {
          const b = labels[i + width];
          if (a !== b) touches[a < b ? a * K + b : b * K + a] = 1;
        }
      }
    }
  }

  const span = 1 / NEAR - 1 / FAR;
  for (let k = 0; k < K; k++) {
    parent[k] = k;
    const d = f.depth[k];
    nearness[k] = d > 0 ? ((1 / Math.max(NEAR, Math.min(FAR, d)) - 1 / FAR) / span) * 100 : -1;
  }

  for (let a = 0; a < K; a++) {
    if (f.count[a] === 0) continue;
    for (let b = a + 1; b < K; b++) {
      if (!touches[a * K + b] || f.count[b] === 0) continue;
      const together = previous[a] >= 0 && previous[a] === previous[b];
      const limit = together ? threshold * STICKY : threshold;
      const dl = f.L[a] - f.L[b];
      const da = f.A[a] - f.A[b];
      const db = f.B[a] - f.B[b];
      if (dl * dl + da * da + db * db > limit * limit) continue;
      // A patch of wall with a small green ball in it has almost the colour
      // of the wall. Its mean hides the ball, its colour votes and its
      // texture do not. So those have to match as well.
      let votes = 0;
      for (let j = 0; j < NOTE_COUNT; j++) {
        votes += Math.abs(f.hist[a * NOTE_COUNT + j] / f.count[a] - f.hist[b * NOTE_COUNT + j] / f.count[b]);
      }
      if (votes > limit * VOTES_PER_COLOUR) continue;
      if (Math.abs(f.texture[a] - f.texture[b]) > limit * TEXTURE_PER_COLOUR) continue;
      // Same colour at another distance is another thing.
      if (nearness[a] >= 0 && nearness[b] >= 0) {
        const step = together ? DEPTH_STEP * STICKY : DEPTH_STEP;
        if (Math.abs(nearness[a] - nearness[b]) > step) continue;
      }
      const ra = find(parent, a);
      const rb = find(parent, b);
      if (ra !== rb) parent[rb] = ra;
    }
  }

  // Pick the leader of every group: whoever led last frame, and of those (or
  // if there is none) the biggest.
  rootLeader.fill(-1);
  for (let k = 0; k < K; k++) {
    if (f.count[k] === 0) continue;
    const root = find(parent, k);
    const current = rootLeader[root];
    if (current < 0) {
      rootLeader[root] = k;
      continue;
    }
    const better =
      wasLeader[k] !== wasLeader[current] ? wasLeader[k] > wasLeader[current] : f.count[k] > f.count[current];
    if (better) rootLeader[root] = k;
  }

  out.count.fill(0);
  out.x.fill(0);
  out.y.fill(0);
  out.L.fill(0);
  out.A.fill(0);
  out.B.fill(0);
  out.hist.fill(0);
  out.chroma.fill(0);
  out.saturation.fill(0);
  out.texture.fill(0);
  out.change.fill(0);
  out.invDepth.fill(0);
  out.depthCount.fill(0);
  wasLeader.fill(0);
  g.count = 0;

  for (let k = 0; k < K; k++) {
    const n = f.count[k];
    if (n === 0) {
      leader[k] = -1;
      previous[k] = -1;
      continue;
    }
    const to = rootLeader[find(parent, k)];
    leader[k] = to;
    previous[k] = to;
    if (to === k) {
      wasLeader[k] = 1;
      g.count++;
    }
    out.count[to] += n;
    out.x[to] += f.x[k] * n;
    out.y[to] += f.y[k] * n;
    out.L[to] += f.L[k] * n;
    out.A[to] += f.A[k] * n;
    out.B[to] += f.B[k] * n;
    out.chroma[to] += f.chroma[k] * n;
    out.saturation[to] += f.saturation[k] * n;
    out.texture[to] += f.texture[k] * n;
    for (let j = 0; j < NOTE_COUNT; j++) out.hist[to * NOTE_COUNT + j] += f.hist[k * NOTE_COUNT + j];
    // Something moving in one corner of a group is still something moving.
    if (f.change[k] > out.change[to]) out.change[to] = f.change[k];
    if (f.depth[k] > 0) {
      out.invDepth[to] += n / f.depth[k];
      out.depthCount[to] += n;
    }
  }

  for (let k = 0; k < K; k++) {
    const n = out.count[k];
    if (n === 0) {
      out.depth[k] = NaN;
      continue;
    }
    out.x[k] /= n;
    out.y[k] /= n;
    out.L[k] /= n;
    out.A[k] /= n;
    out.B[k] /= n;
    out.chroma[k] /= n;
    out.saturation[k] /= n;
    out.texture[k] /= n;
    out.depth[k] = out.depthCount[k] > 0 ? out.depthCount[k] / out.invDepth[k] : NaN;
  }
  return out;
}
