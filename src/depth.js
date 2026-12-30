// Depth from a single camera, to replace the Kinect.
//
// Depth Anything V2 (small) runs in the browser through transformers.js, on
// WebGPU when the device has it. The model runs in a worker (depth-worker.js)
// in its own loop, slower than the colour pipeline. The colour loop just
// reads the latest depth map.
//
// There are two kinds of model:
//
// - relative: knows what is in front of what, not how many metres away it is.
//   The nearest thing in view is treated as NEAR and the farthest as FAR.
// - metric: answers in metres. A wall at 2 m stays at 2 m when something
//   walks in front of it.

import { NEAR, FAR } from './mapping.js';

export const MODELS = {
  // The official Depth Anything V2 metric indoor model (small), converted to
  // ONNX with tools/convert-metric-depth.py and served from this site, since
  // there is no official browser build of it. Half precision, 50 MB.
  metric: { model: 'depth-anything-v2-metric-indoor-small', metric: true, local: true, dtype: 'fp16' },
  relative: { model: 'onnx-community/depth-anything-v2-small', metric: false },
};

export class MonoDepth {
  constructor() {
    this.worker = null;
    this.ready = false;
    this.running = false;
    this.map = null;
    this.ms = 0;
    this.device = '';
    this.size = 0;
    this.metric = false;
    this.low = 0;
    this.high = 1;
    this.primed = false;
    this.error = null;
    this.busy = false;
  }

  // Metres if the device can run that model, otherwise relative depth.
  async load(onStatus = () => {}, kinds = ['metric', 'relative'], device = null) {
    if (this.ready) return;
    let failure = null;
    for (const kind of kinds) {
      try {
        await this.loadOne(onStatus, kind, device);
        return;
      } catch (error) {
        console.warn(`depth model "${kind}" did not load`, error);
        failure = error;
      }
    }
    throw failure;
  }

  async loadOne(onStatus, kind, device) {
    if (this.worker) this.worker.terminate();
    const config = MODELS[kind];
    this.kind = kind;
    this.metric = config.metric;
    this.ready = false;
    onStatus('Loading depth model…');
    this.worker = new Worker(new URL('./depth-worker.js', import.meta.url), { type: 'module' });

    await new Promise((resolve, reject) => {
      this.worker.onerror = (event) => reject(new Error(event.message || 'the depth worker did not start'));
      this.worker.onmessage = (event) => {
        const message = event.data;
        if (message.type === 'progress') onStatus(`Downloading depth model ${message.percent}%`);
        if (message.type === 'error') reject(new Error(message.message));
        if (message.type === 'ready') {
          this.device = message.device;
          this.size = message.size;
          resolve();
        }
      };
      // A phone gets a smaller picture to look at from the start.
      const small = navigator.maxTouchPoints > 0 && Math.min(screen.width, screen.height) < 820;
      this.worker.postMessage({ type: 'load', model: config.model, dtype: config.dtype, local: config.local, small, device });
    });

    this.worker.onmessage = (event) => this.receive(event.data);
    this.worker.onerror = (event) => this.fail(new Error(event.message || 'the depth worker stopped'));
    this.ready = true;
    onStatus(`Depth model ready (${this.metric ? 'metres' : 'relative'}, ${this.device})`);
  }

  // grab: returns a canvas with the current camera frame on it.
  // width, height: size of the depth map the colour pipeline wants.
  start(grab, width, height) {
    this.map = new Float32Array(width * height);
    this.width = width;
    this.height = height;
    this.grab = grab;
    this.primed = false;
    this.running = true;
    this.send();
  }

  send() {
    // There is always at most one frame under way.
    if (!this.running || this.busy) return;
    this.busy = true;
    const canvas = this.grab();
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data.buffer;
    this.worker.postMessage({ type: 'frame', pixels, width: canvas.width, height: canvas.height }, [pixels]);
  }

  receive(message) {
    if (message.type === 'error') return this.fail(new Error(message.message));
    if (message.type !== 'depth') return;
    this.busy = false;
    if (!this.running) return;
    this.ms = message.ms;
    this.size = message.size;
    this.resample(message.data, message.width, message.height, this.width, this.height);
    // Ask for the next one.
    this.send();
  }

  fail(error) {
    console.error('depth', error);
    this.running = false;
    this.busy = false;
    this.error = error;
  }

  resample(data, srcW, srcH, width, height) {
    if (this.metric) {
      // Metres straight from the model. Only fit it to the size we use.
      for (let y = 0; y < height; y++) {
        const sy = Math.min(srcH - 1, Math.floor(((y + 0.5) * srcH) / height));
        for (let x = 0; x < width; x++) {
          const sx = Math.min(srcW - 1, Math.floor(((x + 0.5) * srcW) / width));
          const d = data[sy * srcW + sx];
          this.map[y * width + x] = d < NEAR ? NEAR : d > FAR ? FAR : d;
        }
      }
      this.primed = true;
      return;
    }

    // The relative model's output is inverse depth: bigger is closer. Take
    // the range from the 2nd and 98th percentile and let it drift slowly, so
    // one frame with a hand in front of the lens doesn't rescale the room.
    const sample = [];
    const stride = Math.max(1, Math.floor(data.length / 2000));
    for (let i = 0; i < data.length; i += stride) sample.push(data[i]);
    sample.sort((a, b) => a - b);
    const low = sample[Math.floor(sample.length * 0.02)];
    const high = sample[Math.floor(sample.length * 0.98)];
    if (!this.primed) {
      this.low = low;
      this.high = high;
      this.primed = true;
    } else {
      this.low += (low - this.low) * 0.1;
      this.high += (high - this.high) * 0.1;
    }
    const range = Math.max(1e-6, this.high - this.low);
    const invNear = 1 / NEAR;
    const invFar = 1 / FAR;
    for (let y = 0; y < height; y++) {
      const sy = Math.min(srcH - 1, Math.floor(((y + 0.5) * srcH) / height));
      for (let x = 0; x < width; x++) {
        const sx = Math.min(srcW - 1, Math.floor(((x + 0.5) * srcW) / width));
        let v = (data[sy * srcW + sx] - this.low) / range;
        v = v < 0 ? 0 : v > 1 ? 1 : v;
        this.map[y * width + x] = 1 / (invFar + v * (invNear - invFar));
      }
    }
  }

  stop() {
    this.running = false;
  }
}
