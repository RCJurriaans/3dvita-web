// Where frames come from: the device camera, or a built-in test scene.

export class CameraSource {
  constructor() {
    this.video = document.createElement('video');
    this.video.playsInline = true;
    this.video.muted = true;
    this.hasDepth = false;
  }

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 640 }, height: { ideal: 480 } },
    });
    this.video.srcObject = this.stream;
    await this.video.play();
    this.aspect = this.video.videoWidth / this.video.videoHeight || 4 / 3;
  }

  draw(ctx, width, height) {
    ctx.drawImage(this.video, 0, 0, width, height);
  }

  depth() {
    return null;
  }

  stop() {
    if (this.stream) for (const track of this.stream.getTracks()) track.stop();
    this.video.srcObject = null;
  }
}

// A small room with a few coloured things moving around at known distances.
// It stands in for the Kinect: colour plus true depth, no hardware. Close to
// the virtual experiment in the thesis (coloured squares left, middle, right).
export class DemoSource {
  constructor() {
    this.aspect = 4 / 3;
    this.hasDepth = true;
    this.depthCanvas = document.createElement('canvas');
    this.speckle = null;
    this.depthMap = null;
  }

  async start() {}

  shapes(t) {
    return [
      // x, y and size are fractions of the frame; distance in metres.
      { kind: 'rect', colour: '#2f5fd0', x: 0.82, y: 0.25, size: 0.16, distance: 4.5 },
      { kind: 'speckle', colour: '#b9a27c', x: 0.2, y: 0.78, size: 0.22, distance: 2.5 },
      { kind: 'circle', colour: '#27b04a', x: 0.5 - 0.32 * Math.sin(t / 5.5), y: 0.3, size: 0.17, distance: 3 },
      {
        kind: 'rect',
        colour: '#e02020',
        x: 0.5 + 0.38 * Math.sin(t / 3.5),
        y: 0.55,
        size: 0.2,
        distance: 1.6 + 0.9 * Math.sin(t / 2.3),
      },
    ];
  }

  draw(ctx, width, height, seconds) {
    if (this.depthCanvas.width !== width || this.depthCanvas.height !== height) {
      this.depthCanvas.width = width;
      this.depthCanvas.height = height;
      this.depthCtx = this.depthCanvas.getContext('2d', { willReadFrequently: true });
      this.depthMap = new Float32Array(width * height);
      this.speckle = makeSpeckle(64);
    }
    const dctx = this.depthCtx;

    // Wall at 6 m, floor coming towards the camera.
    const wall = ctx.createLinearGradient(0, 0, width, 0);
    wall.addColorStop(0, '#8d8d92');
    wall.addColorStop(1, '#6f6f76');
    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#4a4540';
    ctx.fillRect(0, height * 0.88, width, height * 0.12);
    dctx.fillStyle = grey(6);
    dctx.fillRect(0, 0, width, height);
    dctx.fillStyle = grey(3.5);
    dctx.fillRect(0, height * 0.88, width, height * 0.12);

    for (const shape of this.shapes(seconds)) {
      const size = shape.size * height * (2.2 / (shape.distance + 0.6));
      const x = shape.x * width;
      const y = shape.y * height;
      for (const [target, fill] of [[ctx, shape.colour], [dctx, grey(shape.distance)]]) {
        target.fillStyle = fill;
        target.beginPath();
        if (shape.kind === 'circle') target.arc(x, y, size / 2, 0, Math.PI * 2);
        else target.rect(x - size / 2, y - size / 2, size, size);
        target.fill();
      }
      if (shape.kind === 'speckle') {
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

export function grey(distance) {
  const v = Math.round((distance / 8) * 255);
  return `rgb(${v},${v},${v})`;
}

export function makeSpeckle(size) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const image = ctx.createImageData(size, size);
  let seed = 12345;
  for (let i = 0; i < size * size; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const v = seed >>> 24;
    image.data[i * 4] = v;
    image.data[i * 4 + 1] = v;
    image.data[i * 4 + 2] = v;
    image.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}
