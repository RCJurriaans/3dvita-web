// The depth model, off the main thread.
//
// It used to run next to the camera loop. On a phone one run takes a few
// hundred milliseconds, and for that long nothing else moved: no picture, no
// new sound. In a worker it can take as long as it needs.

const LIBRARY = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3';

// The model looks at a square of this many pixels. Smaller is faster and
// blurrier. Has to be a multiple of 14.
const SIZES = [518, 392, 294, 224];
const TOO_SLOW_MS = 250;

let lib = null;
let pipe = null;
let size = 0;
let slowRuns = 0;

function setSize(index) {
  size = Math.max(0, Math.min(SIZES.length - 1, index));
  const processor = pipe.processor.image_processor ?? pipe.processor;
  processor.size = { width: SIZES[size], height: SIZES[size] };
}

// local: the model sits in this site's own models/ folder, not on the
// Hugging Face hub.
async function load({ model, dtype, small, local, device: only }) {
  lib = await import(LIBRARY);
  lib.env.allowLocalModels = Boolean(local);
  lib.env.allowRemoteModels = !local;
  if (local) lib.env.localModelPath = new URL('../models/', import.meta.url).href;
  const devices = only ? [only] : self.navigator.gpu ? ['webgpu', 'wasm'] : ['wasm'];
  let failure = null;
  for (const device of devices) {
    try {
      pipe = await lib.pipeline('depth-estimation', model, {
        device,
        ...(dtype ? { dtype } : {}),
        progress_callback: (p) => {
          if (p.status === 'progress' && p.file && p.file.endsWith('.onnx')) {
            self.postMessage({ type: 'progress', percent: Math.round(p.progress) });
          }
        },
      });
      // No graphics card to run on is the slow road. Start small there, and
      // on a phone.
      setSize(device === 'wasm' ? 2 : small ? 1 : 0);
      self.postMessage({ type: 'ready', device, size: SIZES[size] });
      return;
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

async function run({ pixels, width, height }) {
  const began = performance.now();
  const image = new lib.RawImage(new Uint8ClampedArray(pixels), width, height, 4);
  const result = await pipe(image);
  const tensor = result.predicted_depth;
  const dims = tensor.dims;
  const data = new Float32Array(tensor.data);
  const ms = performance.now() - began;

  // Three slow runs in a row: look at a smaller picture from now on.
  slowRuns = ms > TOO_SLOW_MS ? slowRuns + 1 : 0;
  if (slowRuns >= 3 && size < SIZES.length - 1) {
    setSize(size + 1);
    slowRuns = 0;
  }

  self.postMessage(
    { type: 'depth', data, width: dims[dims.length - 1], height: dims[dims.length - 2], ms, size: SIZES[size] },
    [data.buffer],
  );
}

self.onmessage = async (event) => {
  try {
    if (event.data.type === 'load') await load(event.data);
    if (event.data.type === 'frame') await run(event.data);
  } catch (error) {
    self.postMessage({ type: 'error', message: String(error && error.message ? error.message : error) });
  }
};
