export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
export const lerp = (a, b, t) => a + (b - a) * t;
// frame-rate independent exponential smoothing
export const damp = (a, b, k, dt) => b + (a - b) * Math.exp(-k * dt);
export const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

// grid-bucketed point set for spacing checks and nearby queries
export class SpatialHash {
  constructor(cell) {
    this.cell = cell;
    this.map = new Map();
  }
  key(cx, cz) {
    return cx * 73856093 ^ cz * 19349663;
  }
  add(item) {
    const k = this.key(Math.floor(item.x / this.cell), Math.floor(item.z / this.cell));
    let b = this.map.get(k);
    if (!b) this.map.set(k, (b = []));
    b.push(item);
  }
  near(x, z, r, cb) {
    const c0 = Math.floor((x - r) / this.cell);
    const c1 = Math.floor((x + r) / this.cell);
    const r0 = Math.floor((z - r) / this.cell);
    const r1 = Math.floor((z + r) / this.cell);
    for (let cx = c0; cx <= c1; cx++) {
      for (let cz = r0; cz <= r1; cz++) {
        const b = this.map.get(this.key(cx, cz));
        if (b) for (const it of b) if (cb(it) === false) return false;
      }
    }
    return true;
  }
  // no stored item closer than max(r, item.r)
  free(x, z, r) {
    return this.near(x, z, r + 30, (it) => (it.x - x) ** 2 + (it.z - z) ** 2 >= Math.max(r, it.r || 0) ** 2);
  }
}
