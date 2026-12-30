// Per-superpixel features: colour histogram, saturation, lightness, texture,
// position and depth. Same four visual features as the thesis, computed in one
// pass over the frame.

import { NOTE_COUNT, HUE_NOTE_A, HUE_NOTE_B, HUE_BLEND } from './color.js';

export function makeFeatures(K) {
  return {
    K,
    count: new Float32Array(K),
    x: new Float32Array(K),
    y: new Float32Array(K),
    L: new Float32Array(K),
    A: new Float32Array(K),
    B: new Float32Array(K),
    hist: new Float32Array(K * NOTE_COUNT), // chroma-weighted votes per note
    chroma: new Float32Array(K), // mean of saturation * value, 0..1
    saturation: new Float32Array(K), // value-weighted mean saturation, 0..1
    texture: new Float32Array(K), // mean |L - blurred L| away from the edges
    depth: new Float32Array(K), // metres, NaN when there is no depth
    change: new Float32Array(K), // how much the colour moved recently
    prevL: new Float32Array(K),
    prevA: new Float32Array(K),
    prevB: new Float32Array(K),
    hasPrev: false,
    valueSum: new Float32Array(K),
    texCount: new Float32Array(K),
    invDepth: new Float32Array(K),
    depthCount: new Float32Array(K),
    moved: new Float32Array(K),
    sorted: new Float32Array(K),
  };
}

// Texturedness as in eq. 4.4 of the thesis: T = |I - blur(I)|.
// Separable box blur, radius in pixels.
export function textureMap(L, width, height, radius, tmp, out) {
  const size = radius * 2 + 1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    for (let x = -radius; x <= radius; x++) sum += L[row + clamp(x, 0, width - 1)];
    for (let x = 0; x < width; x++) {
      tmp[row + x] = sum / size;
      sum += L[row + clamp(x + radius + 1, 0, width - 1)] - L[row + clamp(x - radius, 0, width - 1)];
    }
  }
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let y = -radius; y <= radius; y++) sum += tmp[clamp(y, 0, height - 1) * width + x];
    for (let y = 0; y < height; y++) {
      const i = y * width + x;
      out[i] = Math.abs(L[i] - sum / size);
      sum += tmp[clamp(y + radius + 1, 0, height - 1) * width + x] - tmp[clamp(y - radius, 0, height - 1) * width + x];
    }
  }
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// depth: Float32Array in metres per pixel, or null.
// residual: change per pixel with the camera's own movement taken out (see
// motion.js), or null to compare the mean colour of each patch with the
// previous frame.
export function extractFeatures(f, frame, labels, texture, depth, width, height, residual = null) {
  const { K } = f;
  const { L, A, B, H, S, V } = frame;
  f.count.fill(0);
  f.x.fill(0);
  f.y.fill(0);
  f.L.fill(0);
  f.A.fill(0);
  f.B.fill(0);
  f.hist.fill(0);
  f.chroma.fill(0);
  f.saturation.fill(0);
  f.texture.fill(0);
  f.valueSum.fill(0);
  f.texCount.fill(0);
  f.invDepth.fill(0);
  f.depthCount.fill(0);
  f.moved.fill(0);

  let i = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      const k = labels[i];
      f.count[k]++;
      f.x[k] += x;
      f.y[k] += y;
      f.L[k] += L[i];
      f.A[k] += A[i];
      f.B[k] += B[i];

      // A grey or near-black pixel has no meaningful hue, so its vote is
      // weighted by how colourful it actually is.
      const weight = S[i] * V[i];
      const h = H[i];
      const o = k * NOTE_COUNT;
      f.hist[o + HUE_NOTE_A[h]] += weight * (1 - HUE_BLEND[h]);
      f.hist[o + HUE_NOTE_B[h]] += weight * HUE_BLEND[h];
      f.chroma[k] += weight;
      f.saturation[k] += S[i] * V[i];
      f.valueSum[k] += V[i];
      if (residual) f.moved[k] += residual[i];

      // Superpixel borders sit on image edges. Leaving them out keeps object
      // outlines from counting as texture.
      const inside =
        x > 0 && y > 0 && x < width - 1 && y < height - 1 &&
        labels[i - 1] === k && labels[i + 1] === k &&
        labels[i - width] === k && labels[i + width] === k;
      if (inside) {
        f.texture[k] += texture[i];
        f.texCount[k]++;
      }

      if (depth) {
        const d = depth[i];
        if (d > 0) {
          f.invDepth[k] += 1 / d;
          f.depthCount[k]++;
        }
      }
    }
  }

  // Rolling the camera, zooming or the exposure changing moves every patch a
  // bit, and the shift in motion.js does not explain that. What every patch
  // has in common is not news, so the median is taken out.
  let common = 0;
  if (residual) {
    let filled = 0;
    for (let k = 0; k < K; k++) {
      if (f.count[k] > 0) f.sorted[filled++] = f.moved[k] / f.count[k];
    }
    if (filled > 0) {
      const sorted = f.sorted.subarray(0, filled).sort();
      common = sorted[filled >> 1];
    }
  }

  for (let k = 0; k < K; k++) {
    const n = f.count[k];
    if (n === 0) {
      f.depth[k] = NaN;
      f.change[k] *= 0.85;
      continue;
    }
    f.x[k] /= n;
    f.y[k] /= n;
    f.L[k] /= n;
    f.A[k] /= n;
    f.B[k] /= n;
    f.chroma[k] /= n;
    f.saturation[k] = f.valueSum[k] > 0 ? f.saturation[k] / f.valueSum[k] : 0;
    f.texture[k] = f.texCount[k] > 0 ? f.texture[k] / f.texCount[k] : 0;
    // Mean of 1/d, so the nearest part of a patch counts most.
    f.depth[k] = f.depthCount[k] > 0 ? f.depthCount[k] / f.invDepth[k] : NaN;

    let moved = 0;
    if (residual) {
      moved = Math.max(0, f.moved[k] / n - common);
    } else if (f.hasPrev) {
      const dl = f.L[k] - f.prevL[k];
      const da = f.A[k] - f.prevA[k];
      const db = f.B[k] - f.prevB[k];
      moved = Math.sqrt(dl * dl + da * da + db * db);
    }
    // Fast attack, slow decay.
    f.change[k] = Math.max(moved, f.change[k] * 0.85);
    f.prevL[k] = f.L[k];
    f.prevA[k] = f.A[k];
    f.prevB[k] = f.B[k];
  }
  f.hasPrev = true;
}
