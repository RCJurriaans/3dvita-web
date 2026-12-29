// SLIC superpixels, built for video.
//
// The 2014 version ran five full iterations plus a recursive connectivity pass
// on a 640x480 frame, from scratch, every frame. Here the frame is small and
// the cluster centres are kept between frames, so one iteration per frame is
// enough. Keeping the centres also means cluster k is the same patch of the
// world from frame to frame, which is what lets every cluster have its own
// continuous voice.

export class Slic {
  constructor(width, height, wanted, { compactness = 10, depthWeight = 0.5 } = {}) {
    this.width = width;
    this.height = height;
    this.cols = Math.max(1, Math.round(Math.sqrt((wanted * width) / height)));
    this.rows = Math.max(1, Math.round(wanted / this.cols));
    this.K = this.cols * this.rows;
    this.S = Math.sqrt((width * height) / this.K);
    this.compactness = compactness;
    this.depthWeight = depthWeight;

    const K = this.K;
    this.cx = new Float32Array(K);
    this.cy = new Float32Array(K);
    this.cl = new Float32Array(K);
    this.ca = new Float32Array(K);
    this.cb = new Float32Array(K);
    this.cz = new Float32Array(K);
    this.homeX = new Float32Array(K);
    this.homeY = new Float32Array(K);
    this.count = new Float32Array(K);
    this.sums = new Float32Array(K * 6);

    this.labels = new Uint8Array(width * height);
    this.dist = new Float32Array(width * height);
    this.seeded = false;

    const cellW = width / this.cols;
    const cellH = height / this.rows;
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const k = r * this.cols + c;
        this.homeX[k] = (c + 0.5) * cellW;
        this.homeY[k] = (r + 0.5) * cellH;
      }
    }
    // Every pixel starts in its grid cell. Pixels no centre reaches keep the
    // label they had, so this is also the fallback.
    for (let y = 0; y < height; y++) {
      const r = Math.min(this.rows - 1, Math.floor(y / cellH));
      for (let x = 0; x < width; x++) {
        const c = Math.min(this.cols - 1, Math.floor(x / cellW));
        this.labels[y * width + x] = r * this.cols + c;
      }
    }
  }

  seedCentre(k, L, A, B, Z) {
    const x = Math.min(this.width - 1, Math.round(this.homeX[k]));
    const y = Math.min(this.height - 1, Math.round(this.homeY[k]));
    const i = y * this.width + x;
    this.cx[k] = x;
    this.cy[k] = y;
    this.cl[k] = L[i];
    this.ca[k] = A[i];
    this.cb[k] = B[i];
    this.cz[k] = Z ? Z[i] : 0;
  }

  // L, A, B: OKLab planes scaled to 0..100.
  // Z: optional nearness plane on the same 0..100 scale, so depth edges split
  // superpixels as well. The 2014 code had this as a TODO.
  step(L, A, B, Z = null) {
    let iterations = 1;
    if (!this.seeded) {
      for (let k = 0; k < this.K; k++) this.seedCentre(k, L, A, B, Z);
      this.seeded = true;
      iterations = 4;
    }
    for (let i = 0; i < iterations; i++) {
      this.assign(L, A, B, Z);
      this.update(L, A, B, Z);
    }
    return this.labels;
  }

  assign(L, A, B, Z) {
    const { width, height, K, dist, labels } = this;
    const reach = Math.ceil(this.S * 1.5);
    const spatial = (this.compactness / this.S) * (this.compactness / this.S);
    const zw = Z ? this.depthWeight : 0;
    dist.fill(Infinity);

    for (let k = 0; k < K; k++) {
      const cx = this.cx[k];
      const cy = this.cy[k];
      const cl = this.cl[k];
      const ca = this.ca[k];
      const cb = this.cb[k];
      const cz = this.cz[k];
      const x0 = Math.max(0, Math.floor(cx - reach));
      const x1 = Math.min(width, Math.ceil(cx + reach));
      const y0 = Math.max(0, Math.floor(cy - reach));
      const y1 = Math.min(height, Math.ceil(cy + reach));
      for (let y = y0; y < y1; y++) {
        const dy = y - cy;
        let i = y * width + x0;
        for (let x = x0; x < x1; x++, i++) {
          const dl = L[i] - cl;
          const da = A[i] - ca;
          const db = B[i] - cb;
          const dx = x - cx;
          let d = dl * dl + da * da + db * db + spatial * (dx * dx + dy * dy);
          if (zw > 0) {
            const dz = Z[i] - cz;
            d += zw * dz * dz;
          }
          if (d < dist[i]) {
            dist[i] = d;
            labels[i] = k;
          }
        }
      }
    }
  }

  update(L, A, B, Z) {
    const { width, height, K, labels, sums, count } = this;
    sums.fill(0);
    count.fill(0);
    let i = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++, i++) {
        const k = labels[i];
        const o = k * 6;
        sums[o] += x;
        sums[o + 1] += y;
        sums[o + 2] += L[i];
        sums[o + 3] += A[i];
        sums[o + 4] += B[i];
        if (Z) sums[o + 5] += Z[i];
        count[k]++;
      }
    }
    const leash = this.S * 2;
    for (let k = 0; k < K; k++) {
      const n = count[k];
      if (n === 0) {
        this.seedCentre(k, L, A, B, Z);
        continue;
      }
      const o = k * 6;
      this.cx[k] = sums[o] / n;
      this.cy[k] = sums[o + 1] / n;
      this.cl[k] = sums[o + 2] / n;
      this.ca[k] = sums[o + 3] / n;
      this.cb[k] = sums[o + 4] / n;
      this.cz[k] = sums[o + 5] / n;
      // A centre that wandered too far from its grid cell goes back home, so
      // the centres can't all pile up on one object over time.
      const dx = this.cx[k] - this.homeX[k];
      const dy = this.cy[k] - this.homeY[k];
      if (dx * dx + dy * dy > leash * leash) this.seedCentre(k, L, A, B, Z);
    }
  }
}
