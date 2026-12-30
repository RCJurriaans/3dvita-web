import { makeFrame, convertFrame } from './color.js';
import { Slic } from './slic.js';
import { makeFeatures, extractFeatures, textureMap } from './features.js';
import { mapVoices, voiceLevel, DEFAULTS, PARAMS, P_GAIN, NEAR, FAR } from './mapping.js';
import { AudioEngine } from './audio.js';
import { CameraSource, DemoSource } from './sources.js';
import { MonoDepth } from './depth.js';
import { EgoMotion } from './motion.js';
import { makeGroups, groupPatches } from './groups.js';
import { Experiment } from './experiment.js';

const LONG_SIDE = 160; // the frame is analysed at 160 px on its long side
// The camera gives 30 frames a second. A 120 Hz phone screen would otherwise
// have us analyse every frame four times.
const FRAME_MS = 1000 / 30;

const $ = (id) => document.getElementById(id);
const view = $('view');
const overlay = $('overlay');
const depthView = $('depth-view');
const viewCtx = view.getContext('2d', { willReadFrequently: true });
const overlayCtx = overlay.getContext('2d');
const depthCtx = depthView.getContext('2d');

const monoCanvas = document.createElement('canvas');
const monoCtx = monoCanvas.getContext('2d', { willReadFrequently: true });

const audio = new AudioEngine();
const mono = new MonoDepth();
const opts = { ...DEFAULTS };
const experiment = new Experiment({
  panel: $('experiment'),
  text: $('exp-text'),
  answer: $('exp-answer'),
  blind: $('exp-blind'),
  results: $('exp-results'),
  stage: $('stage'),
});

let running = false;
let source = null;
let pipeline = null;
let startedAt = 0;
let stats = { frames: 0, visionMs: 0, since: 0 };
let lastFrame = 0;

function setStatus(text) {
  $('status').textContent = text;
}

function readControls() {
  opts.spread = Number($('spread').value);
  opts.floor = Number($('floor').value);
  opts.pulse = Number($('pulse').value);
  opts.merge = Number($('merge').value);
  for (const id of ['spread', 'floor', 'pulse', 'compactness', 'volume', 'merge']) {
    $(`${id}-value`).textContent = Number($(id).value).toFixed(id === 'compactness' || id === 'merge' ? 0 : 2);
  }
  if (pipeline) pipeline.slic.compactness = Number($('compactness').value);
  audio.setVolume(Number($('volume').value));
}

function buildPipeline(aspect) {
  const width = aspect >= 1 ? LONG_SIDE : Math.round(LONG_SIDE * aspect);
  const height = aspect >= 1 ? Math.round(LONG_SIDE / aspect) : LONG_SIDE;
  const n = width * height;
  const slic = new Slic(width, height, Number($('superpixels').value), {
    compactness: Number($('compactness').value),
  });
  view.width = width;
  view.height = height;
  depthView.width = width;
  depthView.height = height;
  // Big enough for round dots, not so big that a phone has to clear millions
  // of pixels every frame.
  const scale = Math.max(2, Math.min(6, Math.round((window.devicePixelRatio || 1) * 3)));
  overlay.width = width * scale;
  overlay.height = height * scale;
  $('stage').style.aspectRatio = `${width} / ${height}`;
  return {
    width,
    height,
    n,
    slic,
    frame: makeFrame(n),
    features: makeFeatures(slic.K),
    motion: new EgoMotion(width, height),
    groups: makeGroups(slic.K),
    level: { scale: 0 },
    texture: new Float32Array(n),
    scratch: new Float32Array(n),
    nearness: new Float32Array(n),
    params: new Float32Array(slic.K * PARAMS),
    positions: new Float32Array(slic.K * 3),
    depthImage: depthCtx.createImageData(width, height),
  };
}

async function start() {
  $('toggle').disabled = true;
  try {
    const kind = $('source').value;
    source = kind === 'camera' ? new CameraSource() : kind === 'experiment' ? experiment.source : new DemoSource();
    setStatus(source instanceof CameraSource ? 'Waiting for the camera…' : 'Starting…');
    await source.start();
    pipeline = buildPipeline(source.aspect);
    await audio.start(pipeline.slic.K, { panning: $('panning').value, volume: Number($('volume').value) });
    readControls();
    running = true;
    startedAt = performance.now();
    lastFrame = 0;
    stats = { frames: 0, visionMs: 0, since: startedAt };
    $('toggle').textContent = 'Stop';
    setStatus('Running');
    if (source === experiment.source) experiment.begin();
    syncDepth();
    requestAnimationFrame(tick);
  } catch (error) {
    console.error(error);
    setStatus(`Could not start: ${error.message}`);
    if (source) source.stop();
    source = null;
  }
  $('toggle').disabled = false;
}

async function stop() {
  running = false;
  experiment.end();
  mono.stop();
  if (source) source.stop();
  source = null;
  await audio.stop();
  $('toggle').textContent = 'Start';
  setStatus('Stopped');
}

// The demo scene knows its own depth. The camera needs the model.
async function syncDepth() {
  const wanted = $('depth').checked;
  mono.stop();
  if (!running || !wanted || source.hasDepth) return;
  try {
    await mono.load(setStatus);
    if (running && $('depth').checked && !source.hasDepth) {
      // The model gets its own, larger and clean copy of the frame.
      monoCanvas.width = pipeline.width * 2;
      monoCanvas.height = pipeline.height * 2;
      const grab = () => {
        if (source) source.draw(monoCtx, monoCanvas.width, monoCanvas.height);
        return monoCanvas;
      };
      mono.start(grab, pipeline.width, pipeline.height);
    }
  } catch (error) {
    console.error(error);
    setStatus(`Depth model failed to load: ${error.message}`);
    $('depth').checked = false;
  }
}

function currentDepth() {
  if (!$('depth').checked) return null;
  if (source.hasDepth) return source.depth();
  return mono.running && mono.primed ? mono.map : null;
}

function tick(now) {
  if (!running) return;
  requestAnimationFrame(tick);
  if (now - lastFrame < FRAME_MS - 4) return;
  lastFrame = now;
  const p = pipeline;
  const began = performance.now();

  experiment.frame(now);
  source.draw(viewCtx, p.width, p.height, (now - startedAt) / 1000);
  const image = viewCtx.getImageData(0, 0, p.width, p.height);
  convertFrame(image.data, p.frame);

  const depth = currentDepth();
  let nearness = null;
  if (depth) {
    nearness = p.nearness;
    const scale = 100 / (1 / NEAR - 1 / FAR);
    for (let i = 0; i < p.n; i++) {
      const d = depth[i] < NEAR ? NEAR : depth[i] > FAR ? FAR : depth[i];
      nearness[i] = (1 / d - 1 / FAR) * scale;
    }
  }

  const labels = p.slic.step(p.frame.L, p.frame.A, p.frame.B, nearness);
  textureMap(p.frame.L, p.width, p.height, 2, p.scratch, p.texture);
  const residual = p.motion.step(p.frame.L, p.frame.A, p.frame.B);
  extractFeatures(p.features, p.frame, labels, p.texture, depth, p.width, p.height, residual);
  const voices = groupPatches(p.features, labels, p.width, p.height, opts.merge, p.groups);
  mapVoices(voices, p.width, p.height, opts, p.params, p.positions, p.level);
  audio.update(p.params, p.positions);

  stats.visionMs += performance.now() - began;
  stats.frames++;

  draw(image, labels, nearness);
  if (now - stats.since > 500) report(now);
}

function draw(image, labels, nearness) {
  const p = pipeline;
  const { width, height } = p;
  const data = image.data;
  const leader = p.groups.leader;

  if ($('borders').checked) {
    for (let y = 0; y < height - 1; y++) {
      for (let x = 0; x < width - 1; x++) {
        const i = y * width + x;
        if (labels[i] === labels[i + 1] && labels[i] === labels[i + width]) continue;
        // Bright between two voices, faint between two superpixels that
        // play as one.
        const own = leader[labels[i]];
        const split = own !== leader[labels[i + 1]] || own !== leader[labels[i + width]];
        const mix = split ? 1 : 0.18;
        data[i * 4] += (255 - data[i * 4]) * mix;
        data[i * 4 + 1] += (255 - data[i * 4 + 1]) * mix;
        data[i * 4 + 2] += (255 - data[i * 4 + 2]) * mix;
      }
    }
  }
  viewCtx.putImageData(image, 0, 0);

  depthView.hidden = !nearness;
  if (nearness) {
    const out = p.depthImage.data;
    for (let i = 0; i < p.n; i++) {
      const v = Math.sqrt(nearness[i] / 100) * 255;
      out[i * 4] = v;
      out[i * 4 + 1] = v;
      out[i * 4 + 2] = v;
      out[i * 4 + 3] = 255;
    }
    depthCtx.putImageData(p.depthImage, 0, 0);
  }

  // One dot per voice. Size is how loud it is right now.
  const scale = overlay.width / width;
  const f = p.groups.features;
  const loudest = voiceLevel(f.K);
  overlayCtx.clearRect(0, 0, overlay.width, overlay.height);
  for (let k = 0; k < f.K; k++) {
    if (f.count[k] === 0) continue;
    const gain = Math.min(1, p.params[k * PARAMS + P_GAIN] / loudest);
    const radius = (1.5 + 9 * Math.sqrt(gain)) * (scale / 4);
    overlayCtx.beginPath();
    overlayCtx.arc((f.x[k] + 0.5) * scale, (f.y[k] + 0.5) * scale, radius, 0, Math.PI * 2);
    overlayCtx.fillStyle = `rgba(255,255,255,${0.25 + 0.6 * gain})`;
    overlayCtx.fill();
    overlayCtx.lineWidth = scale / 4;
    overlayCtx.strokeStyle = 'rgba(0,0,0,0.6)';
    overlayCtx.stroke();
  }
}

function report(now) {
  const seconds = (now - stats.since) / 1000;
  const fps = stats.frames / seconds;
  const vision = stats.visionMs / Math.max(1, stats.frames);
  const parts = [
    `${fps.toFixed(0)} fps`,
    `${vision.toFixed(1)} ms per frame`,
    `${pipeline.groups.count} voices from ${pipeline.slic.K} superpixels`,
    `${pipeline.width}×${pipeline.height}`,
  ];
  if (mono.running) parts.push(`depth ${mono.ms.toFixed(0)} ms (${mono.metric ? 'metres' : 'relative'}, ${mono.device}, ${mono.size} px)`);
  $('stats').textContent = parts.join(' · ');
  const [left, right] = audio.levels();
  $('meter-left').style.width = `${Math.min(100, left * 400)}%`;
  $('meter-right').style.width = `${Math.min(100, right * 400)}%`;
  stats = { frames: 0, visionMs: 0, since: now };
  if (mono.error) {
    setStatus(`Depth model stopped: ${mono.error.message}`);
    mono.error = null;
    $('depth').checked = false;
  }
}

async function restart() {
  if ($('source').value === 'experiment') experiment.requestMotion();
  if (!running) return;
  await stop();
  await start();
}

$('toggle').addEventListener('click', () => {
  if (running) return stop();
  audio.unlock();
  if ($('source').value === 'experiment') experiment.requestMotion();
  return start();
});
$('source').addEventListener('change', restart);
$('superpixels').addEventListener('change', restart);
$('depth').addEventListener('change', syncDepth);
$('panning').addEventListener('change', () => audio.setPanning($('panning').value));
for (const id of ['spread', 'floor', 'pulse', 'compactness', 'volume', 'merge']) {
  $(id).addEventListener('input', readControls);
}
readControls();

// Handy when poking at it from the console.
window.vita = { audio, mono, opts, experiment, get pipeline() { return pipeline; } };
