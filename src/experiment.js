// The location task from chapter 5 of the thesis, as something you can run
// on yourself.
//
// 2014: a red marker somewhere on a semi-circle of 2.5 m, the subject turns
// their head until they think it is in front of them and presses a button.
// A trial counts when the marker is in the camera's view at that moment.
//
// Here the room is virtual and goes all the way around. You turn by dragging,
// with the arrow keys, or on a phone by turning yourself. The picture is
// hidden, so the sound is all you have.

import { grey, makeSpeckle } from './sources.js';

const HFOV = 60;
const TRIALS = 10;
const TARGET_DISTANCE = 2.5;
const MIN_TURN = 40; // the target is never in view when a trial starts
const TURN_SPEED = 70; // degrees per second with the arrow keys
const REVEAL_MS = 2200;

const RAD = Math.PI / 180;

function wrap(degrees) {
  return ((((degrees + 180) % 360) + 360) % 360) - 180;
}

export class ExperimentSource {
  constructor() {
    this.aspect = 4 / 3;
    this.hasDepth = true;
    this.yaw = 0;
    this.target = 0;
    this.depthCanvas = document.createElement('canvas');
    this.depthMap = null;
    // Things in the room that are not the target. They never move.
    this.furniture = [
      { kind: 'circle', colour: '#27b04a', azimuth: 105, y: 0.3, size: 0.2, distance: 4 },
      { kind: 'rect', colour: '#2f5fd0', azimuth: -65, y: 0.28, size: 0.2, distance: 4.5 },
      { kind: 'speckle', colour: '#b9a27c', azimuth: 170, y: 0.7, size: 0.26, distance: 3 },
      { kind: 'rect', colour: '#2f5fd0', azimuth: -150, y: 0.6, size: 0.16, distance: 5 },
    ];
  }

  async start() {}

  draw(ctx, width, height) {
    if (this.depthCanvas.width !== width || this.depthCanvas.height !== height) {
      this.depthCanvas.width = width;
      this.depthCanvas.height = height;
      this.depthCtx = this.depthCanvas.getContext('2d', { willReadFrequently: true });
      this.depthMap = new Float32Array(width * height);
      this.speckle = makeSpeckle(64);
    }
    const dctx = this.depthCtx;
    const focal = width / 2 / Math.tan((HFOV / 2) * RAD);
    const horizon = Math.round(height * 0.86);

    // The wall changes shade slowly as you turn, so turning is audible too.
    for (let x = 0; x < width; x++) {
      const azimuth = this.yaw * RAD + Math.atan((x + 0.5 - width / 2) / focal);
      const shade = Math.round(118 + 16 * Math.sin(azimuth * 3) + 8 * Math.sin(azimuth * 7 + 1));
      ctx.fillStyle = `rgb(${shade},${shade},${shade + 5})`;
      ctx.fillRect(x, 0, 1, horizon);
    }
    ctx.fillStyle = '#4a4540';
    ctx.fillRect(0, horizon, width, height - horizon);
    dctx.fillStyle = grey(6);
    dctx.fillRect(0, 0, width, horizon);
    dctx.fillStyle = grey(3.5);
    dctx.fillRect(0, horizon, width, height - horizon);

    const target = { kind: 'rect', colour: '#e02020', azimuth: this.target, y: 0.5, size: 0.3, distance: TARGET_DISTANCE };
    for (const thing of [...this.furniture, target]) {
      const relative = wrap(thing.azimuth - this.yaw);
      if (Math.abs(relative) > 75) continue;
      const size = thing.size * height * (2.2 / (thing.distance + 0.6));
      const x = width / 2 + focal * Math.tan(relative * RAD);
      const y = thing.y * height;
      for (const [canvas, fill] of [[ctx, thing.colour], [dctx, grey(thing.distance)]]) {
        canvas.fillStyle = fill;
        canvas.beginPath();
        if (thing.kind === 'circle') canvas.arc(x, y, size / 2, 0, Math.PI * 2);
        else canvas.rect(x - size / 2, y - size / 2, size, size);
        canvas.fill();
      }
      if (thing.kind === 'speckle') {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x - size / 2, y - size / 2, size, size);
        ctx.clip();
        ctx.globalAlpha = 0.55;
        ctx.drawImage(this.speckle, x - size / 2, y - size / 2);
        ctx.restore();
      }
    }

    const pixels = dctx.getImageData(0, 0, width, height).data;
    for (let i = 0; i < this.depthMap.length; i++) this.depthMap[i] = (pixels[i * 4] / 255) * 8;
  }

  depth() {
    return this.depthMap;
  }

  stop() {}
}

// Chance of getting at least `hits` out of `n` when each trial succeeds with
// probability p. The thesis used the same binomial model (eq. 5.1).
export function binomialTail(hits, n, p) {
  let total = 0;
  for (let k = hits; k <= n; k++) {
    let choose = 1;
    for (let i = 0; i < k; i++) choose = (choose * (n - i)) / (i + 1);
    total += choose * Math.pow(p, k) * Math.pow(1 - p, n - k);
  }
  return Math.min(1, total);
}

export function summarise(trials) {
  const n = trials.length;
  const hits = trials.filter((t) => t.inView).length;
  const frames = trials.reduce((sum, t) => sum + t.frames, 0);
  const framesInView = trials.reduce((sum, t) => sum + t.framesInView, 0);
  const chance = frames > 0 ? framesInView / frames : 0;
  const half = Math.floor(n / 2);
  return {
    n,
    hits,
    chance,
    p: binomialTail(hits, n, chance),
    firstHalf: trials.slice(0, half).filter((t) => t.inView).length,
    secondHalf: trials.slice(n - half).filter((t) => t.inView).length,
    half,
    meanError: trials.reduce((sum, t) => sum + Math.abs(t.error), 0) / n,
    meanSeconds: trials.reduce((sum, t) => sum + t.seconds, 0) / n,
  };
}

export class Experiment {
  constructor(elements) {
    this.el = elements; // { panel, text, answer, blind, results, stage }
    this.source = new ExperimentSource();
    this.active = false;
    this.trials = [];
    this.keys = { left: false, right: false };
    this.manualYaw = 0;
    this.heading = null;
    this.headingZero = null;
    this.lastFrame = 0;
    this.phase = 'idle'; // idle | searching | reveal | done

    this.el.answer.addEventListener('click', () => this.answer());
    this.el.blind.addEventListener('change', () => this.applyBlind());
    window.addEventListener('keydown', (event) => this.onKey(event, true));
    window.addEventListener('keyup', (event) => this.onKey(event, false));

    let dragX = null;
    const stage = this.el.stage;
    stage.addEventListener('pointerdown', (event) => {
      if (!this.active) return;
      dragX = event.clientX;
      stage.setPointerCapture(event.pointerId);
    });
    stage.addEventListener('pointermove', (event) => {
      if (dragX === null) return;
      // Dragging moves the room, like a panorama: drag left to look right.
      this.manualYaw -= ((event.clientX - dragX) / stage.clientWidth) * HFOV;
      dragX = event.clientX;
    });
    const release = () => (dragX = null);
    stage.addEventListener('pointerup', release);
    stage.addEventListener('pointercancel', release);
  }

  // iOS only hands out motion data after asking, and only from a tap.
  requestMotion() {
    const Orientation = window.DeviceOrientationEvent;
    if (!Orientation) return;
    const listen = () => window.addEventListener('deviceorientation', (event) => this.onOrientation(event));
    if (this.listening) return;
    this.listening = true;
    if (typeof Orientation.requestPermission === 'function') {
      Orientation.requestPermission().then((state) => state === 'granted' && listen()).catch(() => {});
    } else {
      listen();
    }
  }

  // Which way the back camera points, as a compass heading. Works with the
  // phone held upright, where alpha on its own does not.
  onOrientation(event) {
    if (event.alpha === null || event.beta === null) return;
    const a = event.alpha * RAD;
    const b = event.beta * RAD;
    const g = event.gamma * RAD;
    const x = -(Math.cos(a) * Math.sin(g) + Math.sin(a) * Math.sin(b) * Math.cos(g));
    const y = -(Math.sin(a) * Math.sin(g) - Math.cos(a) * Math.sin(b) * Math.cos(g));
    if (Math.hypot(x, y) < 0.3) return; // camera points at the floor or ceiling
    this.heading = Math.atan2(x, y) / RAD;
    if (this.headingZero === null) this.headingZero = this.heading;
  }

  onKey(event, down) {
    if (!this.active) return;
    if (event.key === 'ArrowLeft') this.keys.left = down;
    else if (event.key === 'ArrowRight') this.keys.right = down;
    else if (event.key === ' ' && down && !event.repeat) this.answer();
    else return;
    event.preventDefault();
  }

  begin() {
    this.active = true;
    this.trials = [];
    this.manualYaw = 0;
    this.headingZero = this.heading;
    this.lastFrame = 0;
    this.el.panel.hidden = false;
    this.el.results.innerHTML = '';
    this.nextTrial();
  }

  end() {
    this.active = false;
    this.phase = 'idle';
    clearTimeout(this.timer);
    this.el.panel.hidden = true;
    this.el.stage.classList.remove('blind');
  }

  applyBlind() {
    const hide = this.active && this.phase === 'searching' && this.el.blind.checked;
    this.el.stage.classList.toggle('blind', hide);
  }

  nextTrial() {
    if (this.trials.length >= TRIALS) return this.finish();
    const side = Math.random() < 0.5 ? -1 : 1;
    this.source.target = wrap(this.source.yaw + side * (MIN_TURN + Math.random() * (180 - MIN_TURN)));
    this.current = { startedAt: performance.now(), frames: 0, framesInView: 0 };
    this.phase = 'searching';
    this.el.answer.disabled = false;
    this.el.text.textContent =
      `Trial ${this.trials.length + 1} of ${TRIALS}. Something red is in the room. ` +
      'Turn until it is straight ahead, then press the button.';
    this.applyBlind();
  }

  // Called once per frame by the main loop.
  frame(now) {
    if (!this.active) return;
    const dt = this.lastFrame ? Math.min(0.1, (now - this.lastFrame) / 1000) : 0;
    this.lastFrame = now;
    if (this.keys.left) this.manualYaw -= TURN_SPEED * dt;
    if (this.keys.right) this.manualYaw += TURN_SPEED * dt;
    const turned = this.heading !== null && this.headingZero !== null ? this.heading - this.headingZero : 0;
    this.source.yaw = wrap(this.manualYaw + turned);

    if (this.phase === 'searching') {
      this.current.frames++;
      if (Math.abs(wrap(this.source.target - this.source.yaw)) <= HFOV / 2) this.current.framesInView++;
    }
  }

  answer() {
    if (!this.active || this.phase !== 'searching') return;
    const error = wrap(this.source.target - this.source.yaw);
    const trial = {
      trial: this.trials.length + 1,
      target: Math.round(this.source.target),
      error: Math.round(error * 10) / 10,
      inView: Math.abs(error) <= HFOV / 2,
      seconds: Math.round((performance.now() - this.current.startedAt) / 100) / 10,
      frames: this.current.frames,
      framesInView: this.current.framesInView,
    };
    this.trials.push(trial);
    this.phase = 'reveal';
    this.el.answer.disabled = true;
    this.applyBlind();
    const off = Math.abs(trial.error) < 3 ? 'Straight on it.' : `${Math.abs(Math.round(error))}° too far to the ${error > 0 ? 'left' : 'right'}.`;
    this.el.text.textContent = `${off} ${trial.inView ? 'It was in view.' : 'It was not in view.'}`;
    this.timer = setTimeout(() => this.nextTrial(), REVEAL_MS);
  }

  finish() {
    this.phase = 'done';
    this.applyBlind();
    this.el.answer.disabled = true;
    const s = summarise(this.trials);
    this.el.text.textContent = 'Done. Press Stop and Start to go again.';
    const rows = this.trials
      .map((t) => `<tr><td>${t.trial}</td><td>${t.inView ? 'yes' : 'no'}</td><td>${t.error}°</td><td>${t.seconds} s</td></tr>`)
      .join('');
    this.el.results.innerHTML = `
      <p><strong>${s.hits} of ${s.n}</strong> in view when you pressed.
      While you were searching it was in view ${Math.round(s.chance * 100)}% of the time, so that is what guessing would score
      (p = ${s.p < 0.001 ? s.p.toExponential(1) : s.p.toFixed(3)}).</p>
      <p>First ${s.half}: ${s.firstHalf}. Last ${s.half}: ${s.secondHalf}.
      Off by ${s.meanError.toFixed(0)}° on average, ${s.meanSeconds.toFixed(1)} s per trial.</p>
      <table><thead><tr><th>Trial</th><th>In view</th><th>Error</th><th>Time</th></tr></thead><tbody>${rows}</tbody></table>
      <button type="button" id="exp-download">Download as CSV</button>`;
    this.el.results.querySelector('#exp-download').addEventListener('click', () => this.download());
  }

  download() {
    const header = 'trial,target_deg,error_deg,in_view,seconds,frames,frames_in_view';
    const lines = this.trials.map((t) => [t.trial, t.target, t.error, t.inView, t.seconds, t.frames, t.framesInView].join(','));
    const blob = new Blob([[header, ...lines].join('\n')], { type: 'text/csv' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = '3dvita-location-task.csv';
    link.click();
    URL.revokeObjectURL(link.href);
  }
}
