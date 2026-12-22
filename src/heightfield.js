import * as THREE from 'three';

// Height grid exported from Blender: row r -> z = -half + r*step, col c -> x = -half + c*step.
export class Heightfield {
  constructor(buffer, meta) {
    this.data = new Float32Array(buffer);
    this.n = meta.n;
    this.size = meta.size;
    this.half = meta.size / 2;
    this.step = meta.size / (meta.n - 1);
    this.water = meta.waterLevel;
  }

  raw(c, r) {
    const n = this.n;
    c = Math.min(Math.max(c, 0), n - 1);
    r = Math.min(Math.max(r, 0), n - 1);
    return this.data[r * n + c];
  }

  get(x, z) {
    const fx = (x + this.half) / this.step;
    const fz = (z + this.half) / this.step;
    const c = Math.floor(fx);
    const r = Math.floor(fz);
    const tx = fx - c;
    const tz = fz - r;
    const a = this.raw(c, r);
    const b = this.raw(c + 1, r);
    const d = this.raw(c, r + 1);
    const e = this.raw(c + 1, r + 1);
    return (a * (1 - tx) + b * tx) * (1 - tz) + (d * (1 - tx) + e * tx) * tz;
  }

  normal(x, z, out = new THREE.Vector3()) {
    const e = this.step;
    const hx = this.get(x + e, z) - this.get(x - e, z);
    const hz = this.get(x, z + e) - this.get(x, z - e);
    return out.set(-hx, 2 * e, -hz).normalize();
  }

  slope(x, z) {
    const e = this.step;
    const hx = (this.get(x + e, z) - this.get(x - e, z)) / (2 * e);
    const hz = (this.get(x, z + e) - this.get(x, z - e)) / (2 * e);
    return Math.hypot(hx, hz);
  }

  // true when any probe within radius r sits below the water line
  nearWater(x, z, r) {
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      if (this.get(x + Math.cos(a) * r, z + Math.sin(a) * r) < this.water + 0.2) return true;
    }
    return this.get(x, z) < this.water + 0.2;
  }

  // byte texture of height around the water line, used by the water shader for shore foam/depth
  depthTexture() {
    const n = this.n;
    const px = new Uint8Array(n * n);
    for (let i = 0; i < n * n; i++) px[i] = Math.max(0, Math.min(255, ((this.data[i] + 10) / 20) * 255));
    const tex = new THREE.DataTexture(px, n, n, THREE.RedFormat, THREE.UnsignedByteType);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    return tex;
  }
}
