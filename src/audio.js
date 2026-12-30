// Web Audio graph: synth worklet -> one HRTF panner per voice -> limiter.
// The browser's PannerNode does what OpenAL Soft did in 2014.

import { ROLLOFF } from './mapping.js';

export class AudioEngine {
  constructor() {
    this.context = null;
    this.synth = null;
    this.panners = [];
    this.K = 0;
  }

  // Call this straight from the tap or click. Safari on iOS only lets audio
  // start from inside a user gesture, and by the time the camera prompt has
  // been answered the gesture is gone.
  unlock() {
    if (!this.context) this.context = new AudioContext({ latencyHint: 'interactive' });
    this.context.resume();
  }

  async start(K, { panning = 'HRTF', volume = 0.6 } = {}) {
    this.unlock();
    if (!this.master) {
      await this.context.audioWorklet.addModule(new URL('./synth-worklet.js', import.meta.url));
      this.master = this.context.createGain();
      this.limiter = this.context.createDynamicsCompressor();
      this.limiter.threshold.value = -10;
      this.limiter.ratio.value = 12;
      this.limiter.attack.value = 0.003;
      this.limiter.release.value = 0.1;
      this.master.connect(this.limiter);
      this.limiter.connect(this.context.destination);
      // One meter per ear.
      const splitter = this.context.createChannelSplitter(2);
      this.limiter.connect(splitter);
      this.analysers = [0, 1].map((channel) => {
        const analyser = this.context.createAnalyser();
        analyser.fftSize = 2048;
        splitter.connect(analyser, channel);
        return analyser;
      });
      this.meter = new Float32Array(2048);
    }
    await this.context.resume();
    this.setVolume(volume);
    this.build(K, panning);
  }

  build(K, panning) {
    this.teardown();
    const ctx = this.context;
    this.K = K;
    this.synth = new AudioWorkletNode(ctx, 'vita-synth', {
      numberOfInputs: 0,
      numberOfOutputs: K,
      outputChannelCount: new Array(K).fill(1),
      processorOptions: { voices: K },
    });
    for (let k = 0; k < K; k++) {
      const panner = new PannerNode(ctx, {
        panningModel: panning,
        distanceModel: 'inverse',
        refDistance: 1,
        rolloffFactor: ROLLOFF,
        maxDistance: 20,
        positionZ: -2,
      });
      this.synth.connect(panner, k);
      panner.connect(this.master);
      this.panners.push(panner);
    }
  }

  teardown() {
    if (this.synth) this.synth.disconnect();
    for (const panner of this.panners) panner.disconnect();
    this.synth = null;
    this.panners = [];
  }

  update(params, positions) {
    if (!this.synth) return;
    this.synth.port.postMessage(params);
    const now = this.context.currentTime;
    for (let k = 0; k < this.K; k++) {
      const panner = this.panners[k];
      panner.positionX.setTargetAtTime(positions[k * 3], now, 0.05);
      panner.positionY.setTargetAtTime(positions[k * 3 + 1], now, 0.05);
      panner.positionZ.setTargetAtTime(positions[k * 3 + 2], now, 0.05);
    }
  }

  setVolume(volume) {
    if (this.master) this.master.gain.setTargetAtTime(volume, this.context.currentTime, 0.03);
  }

  setPanning(model) {
    for (const panner of this.panners) panner.panningModel = model;
  }

  // RMS output level per ear: [left, right].
  levels() {
    if (!this.analysers) return [0, 0];
    return this.analysers.map((analyser) => {
      analyser.getFloatTimeDomainData(this.meter);
      let sum = 0;
      for (let i = 0; i < this.meter.length; i++) sum += this.meter[i] * this.meter[i];
      return Math.sqrt(sum / this.meter.length);
    });
  }

  async stop() {
    this.teardown();
    if (this.context) await this.context.suspend();
  }
}
