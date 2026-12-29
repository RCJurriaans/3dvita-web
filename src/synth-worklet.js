// The synth. Runs on the audio thread, one mono output per superpixel.
//
// 2014: render one second of samples per superpixel, per frame, then play
// them. Now: every superpixel has a voice that never stops, and the frame
// loop only moves its parameters. The voice glides to the new values.

const NOTE_HZ = [392.0, 466.16, 523.25, 622.25, 698.46];
const OCTAVES = [0.5, 1, 2];
const PARAMS = 11;
const P_OCTAVE = 5;
const P_CUTOFF = 6;
const P_NOISE = 7;
const P_GAIN = 8;
const P_PULSE_RATE = 9;
const P_PULSE_DEPTH = 10;

const TABLE_SIZE = 2048;
const HARMONICS = 8;
const GLIDE_SECONDS = 0.06;
const PARTIALS = NOTE_HZ.length * OCTAVES.length;

class VitaSynth extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const K = options.processorOptions.voices;
    this.K = K;
    this.target = new Float32Array(K * PARAMS);
    this.current = new Float32Array(K * PARAMS);
    this.phase = new Float64Array(K * PARTIALS);
    this.step = new Float64Array(K * PARTIALS);
    this.lowpass1 = new Float32Array(K);
    this.lowpass2 = new Float32Array(K);
    this.pulsePhase = new Float64Array(K);
    this.lastGain = new Float32Array(K);
    this.amps = new Float32Array(PARTIALS);
    this.random = 0x9e3779b9;

    // A pure sine through a low-pass only gets quieter, which is what the
    // 2014 filter did in practice. The wave needs overtones for the filter to
    // change the timbre, so this is a soft sawtooth: harmonics 1..8 at 1/h.
    this.table = new Float32Array(TABLE_SIZE + 1);
    let peak = 0;
    for (let i = 0; i <= TABLE_SIZE; i++) {
      let v = 0;
      for (let h = 1; h <= HARMONICS; h++) v += Math.sin((2 * Math.PI * h * i) / TABLE_SIZE) / h;
      this.table[i] = v;
      peak = Math.max(peak, Math.abs(v));
    }
    for (let i = 0; i <= TABLE_SIZE; i++) this.table[i] /= peak;

    // Two patches of the same colour would otherwise play the exact same
    // wave, and the ear fuses identical signals into one source somewhere in
    // between. A few cents of detune and a random phase keep them apart.
    for (let k = 0; k < K; k++) {
      const detune = Math.pow(2, ((Math.random() - 0.5) * 16) / 1200);
      this.pulsePhase[k] = Math.random();
      for (let n = 0; n < NOTE_HZ.length; n++) {
        for (let o = 0; o < OCTAVES.length; o++) {
          const i = k * PARTIALS + n * OCTAVES.length + o;
          this.step[i] = (NOTE_HZ[n] * OCTAVES[o] * detune) / sampleRate;
          this.phase[i] = Math.random();
        }
      }
    }

    this.port.onmessage = (event) => {
      if (event.data.length === this.target.length) this.target.set(event.data);
    };
  }

  process(inputs, outputs) {
    const frames = outputs[0][0].length;
    const glide = 1 - Math.exp(-frames / (sampleRate * GLIDE_SECONDS));
    const { K, target, current, table, amps } = this;
    let random = this.random;

    for (let k = 0; k < K; k++) {
      const p = k * PARAMS;
      for (let j = 0; j < PARAMS; j++) current[p + j] += (target[p + j] - current[p + j]) * glide;

      const gain0 = this.lastGain[k];
      const gain1 = current[p + P_GAIN];
      this.lastGain[k] = gain1;
      if (gain0 < 1e-5 && gain1 < 1e-5) continue;

      // Octave cross-fade: three bell curves, one per octave.
      const centre = current[p + P_OCTAVE];
      let o0 = Math.exp(-((-1 - centre) * (-1 - centre)) / 0.4);
      let o1 = Math.exp(-(centre * centre) / 0.4);
      let o2 = Math.exp(-((1 - centre) * (1 - centre)) / 0.4);
      const octaveSum = o0 + o1 + o2;
      o0 /= octaveSum;
      o1 /= octaveSum;
      o2 /= octaveSum;
      for (let n = 0; n < NOTE_HZ.length; n++) {
        const w = current[p + n];
        amps[n * 3] = w * o0;
        amps[n * 3 + 1] = w * o1;
        amps[n * 3 + 2] = w * o2;
      }

      const noise = current[p + P_NOISE];
      const cutoff = Math.min(current[p + P_CUTOFF], sampleRate * 0.45);
      const alpha = 1 - Math.exp((-2 * Math.PI * cutoff) / sampleRate);
      const pulseStep = current[p + P_PULSE_RATE] / sampleRate;
      const pulseDepth = current[p + P_PULSE_DEPTH];
      let pulsePhase = this.pulsePhase[k];
      let l1 = this.lowpass1[k];
      let l2 = this.lowpass2[k];
      const out = outputs[k][0];
      const base = k * PARTIALS;

      for (let i = 0; i < frames; i++) {
        let sample = 0;
        for (let q = 0; q < PARTIALS; q++) {
          const amp = amps[q];
          if (amp < 0.004) continue;
          let phase = this.phase[base + q];
          const at = phase * TABLE_SIZE;
          const index = at | 0;
          sample += amp * (table[index] + (table[index + 1] - table[index]) * (at - index));
          phase += this.step[base + q];
          if (phase >= 1) phase -= 1;
          this.phase[base + q] = phase;
        }

        random ^= random << 13;
        random ^= random >>> 17;
        random ^= random << 5;
        sample += noise * ((random >>> 0) / 2147483648 - 1);

        // Two one-pole filters in a row: 12 dB per octave, always stable.
        l1 += alpha * (sample - l1);
        l2 += alpha * (l1 - l2);

        pulsePhase += pulseStep;
        if (pulsePhase >= 1) pulsePhase -= 1;
        const pulse = 1 - pulseDepth * (0.5 - 0.5 * Math.cos(2 * Math.PI * pulsePhase));
        const gain = gain0 + ((gain1 - gain0) * i) / frames;
        out[i] = l2 * gain * pulse;
      }

      this.pulsePhase[k] = pulsePhase;
      this.lowpass1[k] = l1;
      this.lowpass2[k] = l2;
    }

    this.random = random;
    return true;
  }
}

registerProcessor('vita-synth', VitaSynth);
