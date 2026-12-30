// Visual features -> synth parameters and a position in the room.
// This is the "music math" of the thesis, made continuous.

import { NOTE_COUNT } from './color.js';

// Table 4.2 of the thesis: light frequency scaled down 40 octaves. Red G4,
// yellow Bb4, green C5, blue Eb5, pink F5. Together that is Eb major
// pentatonic, so any mix of colours is consonant. (The 2014 code was off by
// one slot: yellow A4, green Bb4, blue C5. The thesis table is the right one.)
export const NOTE_HZ = [392.0, 466.16, 523.25, 622.25, 698.46];

// Layout of one voice in the parameter buffer.
export const PARAMS = 11;
export const P_NOTE = 0; // 5 note weights
export const P_OCTAVE = 5; // -1 (octave down) .. +1 (octave up), continuous
export const P_CUTOFF = 6; // low-pass cutoff in Hz
export const P_NOISE = 7; // noise amplitude
export const P_GAIN = 8;
export const P_PULSE_RATE = 9; // Hz
export const P_PULSE_DEPTH = 10; // 0..1

export const NEAR = 0.5; // metres
export const FAR = 8;

export const DEFAULTS = {
  hfov: 60, // horizontal field of view of the camera, degrees
  spread: 1.5, // how much the field of view is stretched around the head
  floor: 0.15, // loudness of a patch that is neither changing nor standing out
  fovea: 0.5, // how much quieter the edges of the view are than the centre
  pulse: 0.3, // depth of the distance pulse
  flatDepth: 2, // metres, used when there is no depth
  noteThreshold: 0.15,
  merge: 7, // colour distance under which neighbouring patches play as one voice
  loudness: 0.3, // what all voices together add up to, see the end of mapVoices
};

// Gain of a voice at full salience. More voices, quieter each.
export function voiceLevel(K) {
  return 5 / Math.sqrt(K);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(lo, hi, v) {
  const t = clamp01((v - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
}

// Where a pixel sits around the listener. The listener looks down -z, +x is
// right and +y is up (Web Audio's default listener).
//
// The 2014 code used x * d * c without subtracting the image centre, so the
// centre of the image ended up about 31 degrees to the right at 3 m. That is
// the "30 degrees to the right" the subjects showed for the middle stimulus.
export function position(x, y, depth, width, height, opts, out) {
  const focal = width / 2 / Math.tan((opts.hfov * Math.PI) / 360);
  const limit = Math.PI / 2;
  let az = opts.spread * Math.atan((x - width / 2) / focal);
  let el = -opts.spread * Math.atan((y - height / 2) / focal);
  az = Math.max(-limit, Math.min(limit, az));
  el = Math.max(-limit * 0.66, Math.min(limit * 0.66, el));
  out[0] = depth * Math.sin(az) * Math.cos(el);
  out[1] = depth * Math.sin(el);
  out[2] = -depth * Math.cos(az) * Math.cos(el);
  return out;
}

// Fills params (K * PARAMS) and positions (K * 3).
// state: { scale } kept between frames by the caller, for the overall level.
export function mapVoices(f, width, height, opts, params, positions, state = null) {
  const { K } = f;
  const pos = [0, 0, 0];

  // The average colour of the whole view. A patch that looks like everything
  // else is background, a patch that differs from it stands out.
  let total = 0;
  let meanL = 0;
  let meanA = 0;
  let meanB = 0;
  for (let k = 0; k < K; k++) {
    total += f.count[k];
    meanL += f.L[k] * f.count[k];
    meanA += f.A[k] * f.count[k];
    meanB += f.B[k] * f.count[k];
  }
  if (total > 0) {
    meanL /= total;
    meanA /= total;
    meanB /= total;
  }
  const expected = total / K;
  const corner = Math.hypot(width / 2, height / 2);
  const level = voiceLevel(K);
  let power = 0;

  for (let k = 0; k < K; k++) {
    const p = k * PARAMS;
    if (f.count[k] === 0) {
      params[p + P_GAIN] = 0;
      continue;
    }

    // Hue -> notes. Small votes are dropped so a patch plays its one or two
    // dominant colours and not a blur of all five.
    const o = k * NOTE_COUNT;
    let votes = 0;
    for (let n = 0; n < NOTE_COUNT; n++) votes += f.hist[o + n];
    let kept = 0;
    for (let n = 0; n < NOTE_COUNT; n++) {
      const share = votes > 0 ? f.hist[o + n] / votes : 0;
      const w = Math.max(0, share - opts.noteThreshold);
      params[p + P_NOTE + n] = w;
      kept += w;
    }
    // Grey, white and black have no hue. They get no notes, only noise.
    const tonal = smoothstep(0.04, 0.3, f.chroma[k]);
    for (let n = 0; n < NOTE_COUNT; n++) {
      params[p + P_NOTE + n] = kept > 0 ? (params[p + P_NOTE + n] / kept) * tonal : 0;
    }

    // Lightness -> octave. The thesis used three hard classes (x0.5, x1, x2),
    // which makes a voice jump an octave when a patch sits on a threshold. The
    // synth cross-fades between the octaves instead.
    params[p + P_OCTAVE] = Math.max(-1, Math.min(1, (f.L[k] / 100 - 0.5) * 2.4));

    // Saturation -> low-pass. Saturated is open and bright, washed out is
    // damped. 200 Hz to about 9 kHz, on a log scale.
    params[p + P_CUTOFF] = 200 * Math.pow(2, 5.5 * clamp01(f.saturation[k]));

    // Texture -> noise.
    params[p + P_NOISE] = clamp01(f.texture[k] / 6) * 0.8 + (1 - tonal) * 0.08;

    // Loudness. A steady patch that looks like the rest of the view fades to
    // the floor, the way a sense adapts. Difference and change bring it back.
    const dl = f.L[k] - meanL;
    const da = f.A[k] - meanA;
    const db = f.B[k] - meanB;
    const standsOut = clamp01(Math.sqrt(dl * dl + da * da + db * db) / 25);
    const changing = clamp01(f.change[k] / 8);
    const salience = Math.max(standsOut, changing);
    const r = Math.hypot(f.x[k] - width / 2, f.y[k] - height / 2) / corner;
    const fovea = 1 - opts.fovea * r * r;
    // Bigger patches are a bit louder, but a small object is never punished
    // for being small. A group of merged patches counts as one big patch.
    const area = Math.sqrt(Math.max(1, Math.min(4, f.count[k] / expected)));
    params[p + P_GAIN] = level * (opts.floor + (1 - opts.floor) * salience) * fovea * area;

    // Depth -> position, and a pulse that speeds up as things get closer.
    const hasDepth = f.depth[k] > 0;
    const depth = hasDepth ? Math.max(NEAR, Math.min(FAR, f.depth[k])) : opts.flatDepth;
    if (hasDepth) {
      const nearness = (1 / depth - 1 / FAR) / (1 / NEAR - 1 / FAR);
      params[p + P_PULSE_RATE] = 1 + 7 * nearness;
      params[p + P_PULSE_DEPTH] = opts.pulse;
    } else {
      params[p + P_PULSE_RATE] = 0;
      params[p + P_PULSE_DEPTH] = 0;
    }

    position(f.x[k], f.y[k], depth, width, height, opts, pos);
    positions[k * 3] = pos[0];
    positions[k * 3 + 1] = pos[1];
    positions[k * 3 + 2] = pos[2];

    // What reaches the ears: the panner makes far voices quieter.
    const heard = params[p + P_GAIN] * distanceGain(depth);
    power += heard * heard;
  }

  // Keep the total about the same, however much is going on. One red ball in
  // an empty room and a busy street should not differ by a factor of ten: the
  // street would be overwhelming and the ball hard to hear. Voices are not in
  // step with each other, so their powers add up, not their gains.
  //
  // A scene with too much in it is always brought down to the target. A quiet
  // scene is only brought up to twice its level, so silence stays quiet.
  const loudness = Math.sqrt(power);
  const target = opts.loudness ?? DEFAULTS.loudness;
  const wanted = target / Math.max(loudness, target / 2);
  let scale = wanted;
  if (state) {
    // Down at once, up slowly. The synth glides to a new gain in 60 ms, so
    // turning down at once does not click, and a sudden busy scene never gets
    // through at full level.
    if (!(state.scale > 0) || wanted < state.scale) state.scale = wanted;
    else state.scale += (wanted - state.scale) * 0.08;
    scale = state.scale;
    state.loudness = loudness * scale;
  }
  for (let k = 0; k < K; k++) params[k * PARAMS + P_GAIN] *= scale;
}

// The distance model of the panners in audio.js.
export const ROLLOFF = 0.6;
export function distanceGain(depth) {
  return 1 / (1 + ROLLOFF * (Math.max(1, depth) - 1));
}
