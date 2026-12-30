// What moved in the scene, with the camera's own movement taken out.
//
// Loudness follows change. A camera in a hand moves all the time, and then
// every patch changes at once. So first find how far the whole picture
// shifted since the previous frame, lay the previous frame on top of this one
// with that shift, and only what still differs counts as change.
//
// It handles a camera that turns or slides. It does not handle rolling or
// zooming; the features take the median change out for that.

const COARSE = 4; // the big search runs on a frame 4 times smaller
const REACH = 5; // coarse pixels each way, so 20 real pixels per frame
const FINE = 3; // real pixels each way around the coarse answer

export class EgoMotion {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    const n = width * height;
    this.prevL = new Float32Array(n);
    this.prevA = new Float32Array(n);
    this.prevB = new Float32Array(n);
    this.smallW = Math.max(1, Math.floor(width / COARSE));
    this.smallH = Math.max(1, Math.floor(height / COARSE));
    this.small = new Float32Array(this.smallW * this.smallH);
    this.prevSmall = new Float32Array(this.smallW * this.smallH);
    this.residual = new Float32Array(n);
    this.primed = false;
    // This frame at (x, y) shows what the previous frame had at (x + dx, y + dy).
    this.dx = 0;
    this.dy = 0;
  }

  shrink(L, out) {
    const { width, smallW, smallH } = this;
    for (let y = 0; y < smallH; y++) {
      for (let x = 0; x < smallW; x++) {
        let sum = 0;
        for (let j = 0; j < COARSE; j++) {
          const row = (y * COARSE + j) * width + x * COARSE;
          for (let i = 0; i < COARSE; i++) sum += L[row + i];
        }
        out[y * smallW + x] = sum / (COARSE * COARSE);
      }
    }
  }

  // Mean absolute difference between a and b shifted by (dx, dy), over the
  // part where they overlap.
  static cost(a, b, width, height, dx, dy, stride) {
    const x0 = Math.max(0, -dx);
    const x1 = Math.min(width, width - dx);
    const y0 = Math.max(0, -dy);
    const y1 = Math.min(height, height - dy);
    let sum = 0;
    let count = 0;
    for (let y = y0; y < y1; y += stride) {
      const row = y * width;
      const other = (y + dy) * width + dx;
      for (let x = x0; x < x1; x += stride) {
        const d = a[row + x] - b[other + x];
        sum += d < 0 ? -d : d;
        count++;
      }
    }
    return count > 0 ? sum / count : Infinity;
  }

  // Returns the change per pixel that the camera's movement does not explain.
  step(L, A, B) {
    const { width, height, residual, prevL, prevA, prevB } = this;
    this.shrink(L, this.small);

    if (!this.primed) {
      residual.fill(0);
      this.dx = 0;
      this.dy = 0;
    } else {
      // Coarse search. A tiny penalty on distance makes a blank wall, where
      // every shift fits, answer "did not move".
      let best = Infinity;
      let bx = 0;
      let by = 0;
      for (let dy = -REACH; dy <= REACH; dy++) {
        for (let dx = -REACH; dx <= REACH; dx++) {
          const c =
            EgoMotion.cost(this.small, this.prevSmall, this.smallW, this.smallH, dx, dy, 1) +
            0.02 * (Math.abs(dx) + Math.abs(dy));
          if (c < best) {
            best = c;
            bx = dx;
            by = dy;
          }
        }
      }
      // Fine search around it, on every second pixel of the full frame.
      best = Infinity;
      let fx = bx * COARSE;
      let fy = by * COARSE;
      for (let dy = by * COARSE - FINE; dy <= by * COARSE + FINE; dy++) {
        for (let dx = bx * COARSE - FINE; dx <= bx * COARSE + FINE; dx++) {
          const c = EgoMotion.cost(L, prevL, width, height, dx, dy, 2) + 0.005 * (Math.abs(dx) + Math.abs(dy));
          if (c < best) {
            best = c;
            fx = dx;
            fy = dy;
          }
        }
      }
      this.dx = fx;
      this.dy = fy;

      // What is left after the shift. The shift is a whole number of pixels
      // and the real one is not, so a pixel may also match one of its four
      // neighbours. That keeps sharp edges from lighting up during a pan.
      let i = 0;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++, i++) {
          const sx = x + fx;
          const sy = y + fy;
          if (sx < 1 || sy < 1 || sx >= width - 1 || sy >= height - 1) {
            // This part was not in view a frame ago. Nothing to compare with.
            residual[i] = 0;
            continue;
          }
          const j = sy * width + sx;
          const l = L[i];
          const a = A[i];
          const b = B[i];
          let d = Math.abs(l - prevL[j]) + Math.abs(a - prevA[j]) + Math.abs(b - prevB[j]);
          if (d > 0.5) {
            let e = Math.abs(l - prevL[j - 1]) + Math.abs(a - prevA[j - 1]) + Math.abs(b - prevB[j - 1]);
            if (e < d) d = e;
            e = Math.abs(l - prevL[j + 1]) + Math.abs(a - prevA[j + 1]) + Math.abs(b - prevB[j + 1]);
            if (e < d) d = e;
            e = Math.abs(l - prevL[j - width]) + Math.abs(a - prevA[j - width]) + Math.abs(b - prevB[j - width]);
            if (e < d) d = e;
            e = Math.abs(l - prevL[j + width]) + Math.abs(a - prevA[j + width]) + Math.abs(b - prevB[j + width]);
            if (e < d) d = e;
          }
          residual[i] = d;
        }
      }
    }

    prevL.set(L);
    prevA.set(A);
    prevB.set(B);
    const swap = this.prevSmall;
    this.prevSmall = this.small;
    this.small = swap;
    this.primed = true;
    return residual;
  }
}
