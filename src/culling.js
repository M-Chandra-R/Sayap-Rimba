import * as THREE from 'three';

// Render layers: what each pass gets to see
export const LAYER = {
  WORLD: 0, // main view, water reflection and shadow map
  MAIN_ONLY: 1, // main view only (ground plants: too small to matter in reflections)
  SHADOW_ONLY: 2, // shadow map only (casters outside the view that still throw shadows into it)
};

const OCCLUDE_FROM = 140; // terrain occlusion only beyond the shadow box, so shadows never pop
const OCCLUSION_BUDGET = 700; // line-of-sight tests per frame (round robin)
const LOD_HYSTERESIS = 4; // metres, stops LOD flicker at the boundaries

/**
 * Conservative terrain occlusion: a coarse grid of the *lowest* terrain height per cell.
 * If a sight line passes below a cell's minimum, the terrain surely hides what's behind it.
 */
export class OcclusionGrid {
  constructor(hf, cellSamples = 8) {
    const { n, data, step, half } = hf;
    this.cs = step * cellSamples;
    this.half = half;
    this.gn = Math.ceil((n - 1) / cellSamples);
    this.min = new Float32Array(this.gn * this.gn);
    for (let gr = 0; gr < this.gn; gr++) {
      for (let gc = 0; gc < this.gn; gc++) {
        let m = Infinity;
        const r1 = Math.min(n - 1, (gr + 1) * cellSamples);
        const c1 = Math.min(n - 1, (gc + 1) * cellSamples);
        for (let r = gr * cellSamples; r <= r1; r++) {
          for (let c = gc * cellSamples; c <= c1; c++) m = Math.min(m, data[r * n + c]);
        }
        this.min[gr * this.gn + gc] = m;
      }
    }
  }

  floor(x, z) {
    const c = Math.floor((x + this.half) / this.cs);
    const r = Math.floor((z + this.half) / this.cs);
    if (c < 0 || r < 0 || c >= this.gn || r >= this.gn) return -Infinity;
    return this.min[r * this.gn + c];
  }

  // true if terrain blocks the line from the eye to (x, y, z)
  blocked(eye, x, y, z) {
    const dx = x - eye.x;
    const dy = y - eye.y;
    const dz = z - eye.z;
    const d = Math.hypot(dx, dz);
    const steps = Math.floor(d / 10);
    for (let s = 2; s < steps - 1; s++) {
      const t = s / steps;
      if (this.floor(eye.x + dx * t, eye.z + dz * t) > eye.y + dy * t + 1.0) return true;
    }
    return false;
  }
}

/**
 * All instances of one plant variant. Every frame (when the camera moved) each instance is
 * distance-culled, cone-culled against the view, occlusion-culled against the terrain, and
 * sorted into the bucket of its LOD. Each bucket is one InstancedMesh per material part.
 */
export class InstanceSet {
  constructor({ levels, count, lodDist, maxDist, cast, small, name }) {
    this.n = count;
    this.lodDist = lodDist;
    this.maxDist = maxDist;
    this.cast = cast;
    this.mats = new Float32Array(count * 16);
    this.cols = new Float32Array(count * 3);
    this.xs = new Float32Array(count);
    this.zs = new Float32Array(count);
    this.rs = new Float32Array(count);
    this.tops = new Float32Array(count);
    this.lod = new Int8Array(count).fill(-1);
    this.occ = new Uint8Array(count);
    this.dist = new Float32Array(count);
    this.meshes = [];
    const bucket = (parts, layer, castShadow, tag) => {
      const matAttr = new THREE.InstancedBufferAttribute(new Float32Array(count * 16), 16).setUsage(THREE.DynamicDrawUsage);
      const colAttr = new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3).setUsage(THREE.DynamicDrawUsage);
      const meshes = parts.map((p) => {
        const m = new THREE.InstancedMesh(p.geometry, p.material, 1);
        m.instanceMatrix = matAttr;
        m.instanceColor = colAttr;
        m.count = 0;
        m.visible = false;
        m.frustumCulled = false; // culled per instance instead
        m.layers.set(layer);
        m.castShadow = castShadow;
        m.receiveShadow = layer !== LAYER.SHADOW_ONLY;
        m.name = `${name}:${tag}`;
        this.meshes.push(m);
        return m;
      });
      return { matAttr, colAttr, meshes, count: 0 };
    };
    const mainLayer = small ? LAYER.MAIN_ONLY : LAYER.WORLD;
    this.main = levels.map((parts, k) => bucket(parts, mainLayer, cast && k <= 1, `lod${k}`));
    // shadow proxies for instances outside the view; far LODs never cast
    this.shadow = cast ? levels.slice(0, 2).map((parts, k) => bucket(parts, LAYER.SHADOW_ONLY, true, `shadow${k}`)) : [];
  }

  set(i, matrix, color, radius, top) {
    matrix.toArray(this.mats, i * 16);
    color.toArray(this.cols, i * 3);
    this.xs[i] = matrix.elements[12];
    this.zs[i] = matrix.elements[14];
    this.rs[i] = radius;
    this.tops[i] = top;
  }

  pickLod(i, d) {
    const ds = this.lodDist;
    let l = 0;
    while (l < ds.length && l < this.main.length - 1 && d > ds[l]) l++;
    const prev = this.lod[i];
    if (prev >= 0 && l !== prev) {
      const edge = l > prev ? ds[prev] : ds[l];
      if (Math.abs(d - edge) < LOD_HYSTERESIS) l = prev;
    }
    this.lod[i] = l;
    return l;
  }

  push(b, i) {
    const k = b.count++;
    const dst = b.matAttr.array;
    const src = this.mats;
    const o = i * 16;
    const p = k * 16;
    for (let j = 0; j < 16; j++) dst[p + j] = src[o + j];
    const c = b.colAttr.array;
    c[k * 3] = this.cols[i * 3];
    c[k * 3 + 1] = this.cols[i * 3 + 1];
    c[k * 3 + 2] = this.cols[i * 3 + 2];
  }

  rebuild(view, shadowReach) {
    const all = [...this.main, ...this.shadow];
    for (const b of all) b.count = 0;
    const { eye, fx, fz, cone, halfH, nearR, fogCull } = view;
    const maxD = Math.min(this.maxDist, fogCull);
    for (let i = 0; i < this.n; i++) {
      const dx = this.xs[i] - eye.x;
      const dz = this.zs[i] - eye.z;
      const d = Math.sqrt(dx * dx + dz * dz);
      this.dist[i] = d;
      const r = this.rs[i];
      // distance culling
      if (d - r > maxD) {
        this.lod[i] = -1;
        continue;
      }
      const l = this.pickLod(i, d);
      // view-cone (frustum) culling in the ground plane; the reflection camera shares the same heading
      let inView = true;
      if (cone && d > nearR + r) {
        const ang = Math.acos(Math.max(-1, Math.min(1, (dx * fx + dz * fz) / d)));
        if (ang > halfH + Math.asin(Math.min(1, r / d))) inView = false;
      }
      // occlusion culling (results come from the round-robin pass)
      if (inView && d > OCCLUDE_FROM && this.occ[i]) inView = false;
      if (inView) this.push(this.main[l], i);
      else if (this.cast && d - r < shadowReach) this.push(this.shadow[Math.min(l, 1)], i);
    }
    for (const b of all) {
      for (const m of b.meshes) {
        m.count = b.count;
        m.visible = b.count > 0;
      }
      if (b.count) {
        b.matAttr.clearUpdateRanges();
        b.matAttr.addUpdateRange(0, b.count * 16);
        b.matAttr.needsUpdate = true;
        b.colAttr.clearUpdateRanges();
        b.colAttr.addUpdateRange(0, b.count * 3);
        b.colAttr.needsUpdate = true;
      }
    }
  }

  stats() {
    return this.main.map((b) => b.count);
  }
}

/** Drives every InstanceSet: decides when to rebuild and spreads occlusion tests over frames. */
export class CullingSystem {
  // shadowReach: half-diagonal of the sun's shadow box around the player
  constructor(hf, shadowReach = 135) {
    this.hf = hf;
    this.shadowReach = shadowReach;
    this.grid = new OcclusionGrid(hf);
    this.sets = [];
    this.lastEye = new THREE.Vector3(Infinity, 0, 0);
    this.lastDir = new THREE.Vector3();
    this.lastFog = -1;
    this.dir = new THREE.Vector3();
    this.rr = 0; // round-robin cursor over all instances
    this.dirty = true;
    this.enabled = true;
  }

  add(set) {
    this.sets.push(set);
  }

  occlusionPass(eye) {
    const total = this.sets.reduce((s, x) => s + x.n, 0);
    if (!total) return false;
    let changed = false;
    for (let k = 0; k < Math.min(OCCLUSION_BUDGET, total); k++) {
      let idx = this.rr++ % total;
      let set = null;
      for (const s of this.sets) {
        if (idx < s.n) {
          set = s;
          break;
        }
        idx -= s.n;
      }
      const d = Math.hypot(set.xs[idx] - eye.x, set.zs[idx] - eye.z);
      const o = d > OCCLUDE_FROM && set.lod[idx] >= 0
        ? +this.grid.blocked(eye, set.xs[idx], set.tops[idx] + 2, set.zs[idx]) : 0;
      if (o !== set.occ[idx]) {
        set.occ[idx] = o;
        changed = true;
      }
    }
    return changed;
  }

  update(camera, fogDensity) {
    const eye = camera.position;
    camera.getWorldDirection(this.dir);
    const moved = eye.distanceToSquared(this.lastEye) > 0.09 || this.dir.dot(this.lastDir) < 0.99985 || fogDensity !== this.lastFog;
    const occChanged = this.enabled && moved ? this.occlusionPass(eye) : false;
    if (!moved && !occChanged && !this.dirty) return;
    this.dirty = false;
    this.lastEye.copy(eye);
    this.lastDir.copy(this.dir);
    this.lastFog = fogDensity;
    const hl = Math.hypot(this.dir.x, this.dir.z);
    const halfV = THREE.MathUtils.degToRad(camera.fov / 2);
    const alt = Math.max(0, eye.y - this.hf.get(eye.x, eye.z));
    const view = {
      eye,
      fx: this.dir.x / (hl || 1),
      fz: this.dir.z / (hl || 1),
      // looking almost straight down: the ground footprint surrounds the camera, skip the cone test
      cone: this.enabled && hl > 0.3,
      halfH: Math.atan(Math.tan(halfV) * camera.aspect) + 0.06,
      nearR: 18 + alt * 1.2,
      // anything past ~98.5% fog is invisible anyway
      fogCull: this.enabled && fogDensity > 0 ? 2.05 / fogDensity : Infinity,
    };
    for (const s of this.sets) s.rebuild(view, this.shadowReach);
  }
}
