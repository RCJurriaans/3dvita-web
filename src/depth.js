// Depth from a single camera, to replace the Kinect.
//
// Depth Anything V2 (small) runs in the browser through transformers.js, on
// WebGPU when the device has it. It gives relative depth: it knows what is in
// front of what, not how many metres away it is. So the nearest thing in view
// is treated as NEAR and the farthest as FAR.
//
// It runs in its own loop, slower than the colour pipeline. The colour loop
// just reads the latest depth map.

import { NEAR, FAR } from './mapping.js';

const LIBRARY = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3';
const MODEL = 'onnx-community/depth-anything-v2-small';

export class MonoDepth {
  constructor() {
    this.pipe = null;
    this.running = false;
    this.map = null;
    this.ms = 0;
    this.device = '';
    this.low = 0;
    this.high = 1;
    this.primed = false;
  }

  async load(onStatus = () => {}) {
    if (this.pipe) return;
    onStatus('Loading depth model…');
    const lib = await import(LIBRARY);
    this.RawImage = lib.RawImage;
    this.device = navigator.gpu ? 'webgpu' : 'wasm';
    this.pipe = await lib.pipeline('depth-estimation', MODEL, {
      device: this.device,
      progress_callback: (p) => {
        if (p.status === 'progress' && p.file && p.file.endsWith('.onnx')) {
          onStatus(`Downloading depth model ${Math.round(p.progress)}%`);
        }
      },
    });
    onStatus(`Depth model ready (${this.device})`);
  }

  // grab: returns a canvas with the current camera frame on it.
  // width, height: size of the depth map the colour pipeline wants.
  start(grab, width, height) {
    this.map = new Float32Array(width * height);
    this.primed = false;
    this.running = true;
    this.loop(grab, width, height);
  }

  async loop(grab, width, height) {
    while (this.running) {
      const began = performance.now();
      try {
        const image = this.RawImage.fromCanvas(grab());
        const result = await this.pipe(image);
        const tensor = result.predicted_depth;
        const dims = tensor.dims;
        this.resample(tensor.data, dims[dims.length - 1], dims[dims.length - 2], width, height);
      } catch (error) {
        console.error('depth', error);
        this.running = false;
        this.error = error;
        return;
      }
      this.ms = performance.now() - began;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  resample(data, srcW, srcH, width, height) {
    // The model's output is inverse depth: bigger is closer. Take the range
    // from the 2nd and 98th percentile and let it drift slowly, so one frame
    // with a hand in front of the lens doesn't rescale the room.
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
    this.fresh = true;
  }

  stop() {
    this.running = false;
  }
}
