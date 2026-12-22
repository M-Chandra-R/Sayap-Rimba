import * as THREE from 'three';
import { mulberry32, SpatialHash } from './util.js';
import { patchFoliage } from './foliage.js';
import { CullingSystem, InstanceSet } from './culling.js';

const DENSITY = { low: 0.45, medium: 0.75, high: 1.0 };
// LOD switch distances in metres (LOD0 below the first, LOD1 below the second, LOD2 beyond)
const LOD_DIST = {
  giant: [90, 230], mid: [65, 170], canopy: [55, 150], palm: [60, 160],
  bush: [30], fern: [28], taro: [30], log: [45, 120], rock: [50, 140],
};
const LOD_SCALE = { low: 0.7, medium: 1.0, high: 1.35 };

// Placement recipes. rule() returns a probability in 0..1 for a candidate spot.
function recipes(hf, plateauH) {
  const W = hf.water;
  return [
    {
      key: 'giant', variants: ['tree_giant_a', 'tree_giant_b'], count: 110, spacing: 18, scale: [0.85, 1.2],
      sink: 0.8, cast: true, crown: 11, canopy: 1.0, trunk: { r: 1.6, h: 24 },
      sway: { sway: 0.00012, bend: 0.0, flutter: 0.05, translucency: 0.7 },
      rule: (x, z, h, s) => (h > W + 1.4 && h < 75 && s < 0.45 && !hf.nearWater(x, z, 7) ? (h > plateauH - 4 ? 0.6 : 1) : 0),
    },
    {
      key: 'mid', variants: ['tree_mid_a', 'tree_mid_b'], count: 360, spacing: 7, scale: [0.65, 1.3],
      sink: 0.4, cast: true, crown: 5.5, canopy: 0.6, trunk: { r: 0.5, h: 11 },
      sway: { sway: 0.0012, bend: 0.0, flutter: 0.05, translucency: 0.7 },
      rule: (x, z, h, s) => (h > W + 0.9 && h < 140 && s < 1.05 ? (h > 60 ? 0.8 : 1) : 0),
    },
    {
      key: 'canopy', variants: ['tree_canopy_a', 'tree_canopy_b'], count: 1500, spacing: 4.2, scale: [0.75, 1.35],
      sink: 0.4, cast: true, crown: 5, canopy: 0.55, trunk: { r: 0.4, h: 10 }, dense: true,
      sway: { sway: 0.0018, bend: 0.0, flutter: 0.05, translucency: 0.7 },
      rule: (x, z, h, s) => (h > W + 1.0 && h < 150 && s < 1.1 && !hf.nearWater(x, z, 3) ? 1 : 0),
    },
    {
      key: 'palm', variants: ['palm_a', 'palm_b'], count: 170, spacing: 5, scale: [0.8, 1.2],
      sink: 0.3, cast: true, crown: 4, canopy: 0.35, trunk: { r: 0.35, h: 9 },
      sway: { sway: 0.0025, bend: 0.0, flutter: 0.06, translucency: 0.6 },
      rule: (x, z, h, s) => (h > W + 0.5 && h < 14 && s < 0.5 ? (hf.nearWater(x, z, 16) ? 1 : 0.12) : 0),
    },
    {
      key: 'bush', variants: ['bush_a'], count: 1300, spacing: 1.6, scale: [0.7, 1.4],
      sink: 0.1, maxDist: 190, cast: false, small: true,
      sway: { sway: 0.0, bend: 0.03, flutter: 0.04, translucency: 0.5 },
      rule: (x, z, h, s) => (h > W + 0.5 && s < 0.9 ? 1 : 0),
    },
    {
      key: 'fern', variants: ['fern_a', 'fern_b'], count: 2400, spacing: 1.3, scale: [0.7, 1.35],
      sink: 0.05, maxDist: 170, cast: false, small: true, shadeBias: true,
      sway: { sway: 0.0, bend: 0.05, flutter: 0.03, translucency: 0.6 },
      rule: (x, z, h, s) => (h > W + 0.4 && s < 0.85 ? 1 : 0),
    },
    {
      key: 'taro', variants: ['taro_a'], count: 800, spacing: 1.6, scale: [0.8, 1.5],
      sink: 0.05, maxDist: 170, cast: false, small: true,
      sway: { sway: 0.0, bend: 0.06, flutter: 0.02, translucency: 0.55 },
      rule: (x, z, h, s) => (h > W + 0.3 && s < 0.7 ? (hf.nearWater(x, z, 12) ? 1 : 0.35) : 0),
    },
    {
      key: 'log', variants: ['log_a'], count: 60, spacing: 8, scale: [0.7, 1.2],
      sink: 0.15, maxDist: 260, cast: true, tiltToGround: true,
      rule: (x, z, h, s) => (h > W + 0.8 && s < 0.25 ? 1 : 0),
    },
    {
      key: 'rock', variants: ['rock_a', 'rock_b', 'rock_c'], count: 320, spacing: 3, scale: [0.5, 2.4],
      sink: 0.35, cast: true, randomTilt: true, collide: true,
      rule: (x, z, h, s) => (h > W - 1.5 ? (s > 0.5 ? 1 : hf.nearWater(x, z, 6) ? 0.8 : 0.18) : 0),
    },
  ];
}

export class Vegetation {
  constructor(scene, hf, canopy, quality, plateauH) {
    this.scene = scene;
    this.hf = hf;
    this.canopy = canopy;
    this.density = DENSITY[quality] ?? 0.75;
    this.msaa = quality !== 'low';
    this.lodScale = LOD_SCALE[quality] ?? 1;
    this.plateauH = plateauH;
    this.culling = new CullingSystem(hf);
    this.trunks = new SpatialHash(20);
    this.rocks = new SpatialHash(20);
    this.crowns = new SpatialHash(30);
    this.placed = {};
    this.group = new THREE.Group();
    this.group.name = 'vegetation';
    scene.add(this.group);
  }

  // Pull the meshes of each named Blender object (multi-material objects come as a Group)
  static extract(gltfScene, name) {
    const root = gltfScene.getObjectByName(name);
    if (!root) throw new Error(`asset ${name} missing`);
    root.updateMatrixWorld(true);
    const parts = [];
    root.traverse((o) => {
      if (o.isMesh) {
        const g = o.geometry.clone();
        g.applyMatrix4(o.matrixWorld);
        parts.push({ geometry: g, material: o.material, name: o.name });
      }
    });
    return parts;
  }

  // LOD levels made in Blender (lod.py); they reuse the LOD0 materials, matched by material name
  static levels(lodScene, vName, parts0) {
    const levels = [parts0];
    for (let k = 1; lodScene?.getObjectByName(`${vName}_lod${k}`); k++) {
      const prefix = `${vName}_lod${k}_`;
      levels.push(Vegetation.extract(lodScene, `${vName}_lod${k}`).map((pt) => {
        const ref = parts0.find((p) => p.material.name === pt.name.slice(prefix.length)) ?? parts0[0];
        return { geometry: pt.geometry, material: ref.material };
      }));
    }
    return levels;
  }

  build(floraScene, rockScene, lodScene) {
    const R = mulberry32(20261222);
    const hf = this.hf;
    const lim = hf.half - 22;
    const trunks = new SpatialHash(10); // shared: no two trunks closer than 2.5 m
    const small = new SpatialHash(8);
    const matCache = new Map();

    for (const rec of recipes(hf, this.plateauH)) {
      const target = Math.round(rec.count * (rec.small || rec.dense ? this.density : Math.max(this.density, 0.7)));
      const pts = [];
      const hash = rec.small ? small : new SpatialHash(Math.max(10, rec.spacing * 2));
      let tries = 0;
      while (pts.length < target && tries < target * 25) {
        tries++;
        const x = (R() * 2 - 1) * lim;
        const z = (R() * 2 - 1) * lim;
        const h = hf.get(x, z);
        const s = hf.slope(x, z);
        let p = rec.rule(x, z, h, s);
        if (rec.shadeBias) p *= 0.35 + 0.65 * Math.min(1, this.canopy.sample(x, z) * 1.5);
        if (p <= 0 || R() > p) continue;
        const sc = rec.scale[0] + (rec.scale[1] - rec.scale[0]) * R();
        const spacing = rec.spacing * (rec.small ? 1 : sc);
        if (!hash.free(x, z, spacing)) continue;
        const clear = rec.small ? 1.4 : 2.5;
        if (!trunks.near(x, z, 4, (it) => (it.x - x) ** 2 + (it.z - z) ** 2 > clear * clear)) continue;
        hash.add({ x, z, r: spacing });
        if (!rec.small) trunks.add({ x, z, r: 0 });
        pts.push({ x, z, h, sc, rot: R() * Math.PI * 2, v: Math.floor(R() * rec.variants.length), t1: R(), t2: R() });
      }
      this.placed[rec.key] = pts;

      // colliders + canopy
      for (const p of pts) {
        if (rec.trunk) this.trunks.add({ x: p.x, z: p.z, r: rec.trunk.r * p.sc, top: p.h + rec.trunk.h * p.sc, base: p.h - 2 });
        if (rec.crown) {
          this.canopy.addCrown(p.x, p.z, rec.crown * p.sc, rec.canopy);
          this.crowns.add({ x: p.x, z: p.z, r: rec.crown * p.sc * 0.8, y0: p.h + (rec.trunk.h * 0.75) * p.sc, y1: p.h + rec.trunk.h * 1.25 * p.sc });
        }
        if (rec.collide) this.rocks.add({ x: p.x, z: p.z, r: 1.1 * p.sc, top: p.h + 0.9 * p.sc });
      }

      // one culled + LOD-bucketed instance set per variant
      const src = rec.key === 'rock' ? rockScene : floraScene;
      rec.variants.forEach((vName, vi) => {
        const parts = Vegetation.extract(src, vName).map((pt) => ({
          geometry: pt.geometry,
          material: this.prepMaterial(pt.material, rec, matCache),
        }));
        const list = pts.filter((p) => p.v === vi);
        if (!list.length) return;
        // bounds of the model (horizontal reach + height), scaled per instance
        const box = new THREE.Box3();
        for (const part of parts) {
          part.geometry.computeBoundingBox();
          box.union(part.geometry.boundingBox);
        }
        const reach = Math.max(-box.min.x, box.max.x, -box.min.z, box.max.z) + 1;
        const set = new InstanceSet({
          levels: Vegetation.levels(lodScene, vName, parts),
          count: list.length,
          lodDist: (LOD_DIST[rec.key] ?? [60, 160]).map((d) => d * this.lodScale),
          maxDist: rec.maxDist ?? Infinity,
          cast: !!rec.cast,
          small: !!rec.small,
          name: vName,
        });
        const m4 = new THREE.Matrix4();
        const q = new THREE.Quaternion();
        const e = new THREE.Euler();
        const pos = new THREE.Vector3();
        const scl = new THREE.Vector3();
        const col = new THREE.Color();
        const nrm = new THREE.Vector3();
        list.forEach((p, i) => {
          e.set(0, p.rot, 0);
          if (rec.randomTilt) e.set((p.t1 - 0.5) * 0.5, p.rot, (p.t2 - 0.5) * 0.5);
          q.setFromEuler(e);
          if (rec.tiltToGround) {
            hf.normal(p.x, p.z, nrm);
            q.premultiply(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), nrm));
          }
          pos.set(p.x, p.h - rec.sink * p.sc, p.z);
          scl.setScalar(p.sc);
          if (rec.key === 'rock') scl.set(p.sc * (0.8 + p.t1 * 0.4), p.sc * (0.7 + p.t2 * 0.5), p.sc);
          m4.compose(pos, q, scl);
          // darker and slightly cooler under dense canopy
          const cov = Math.min(1, this.canopy.sample(p.x, p.z));
          const shade = rec.small ? 1 - 0.45 * cov : 1 - 0.15 * cov;
          col.setRGB(shade * (0.92 + p.t1 * 0.16), shade * (0.95 + p.t2 * 0.1), shade * 0.95);
          set.set(i, m4, col, reach * p.sc * 1.2, pos.y + box.max.y * p.sc);
        });
        for (const m of set.meshes) this.group.add(m);
        this.culling.add(set);
      });
    }
  }

  // Per recipe material clones so each plant type gets its own wind settings
  prepMaterial(src, rec, cache) {
    const key = `${src.name}|${rec.key}`;
    if (cache.has(key)) return cache.get(key);
    const m = src.clone();
    const isLeaf = /leaves/.test(src.name);
    const isStem = /stem/.test(src.name);
    if (/bark/.test(src.name)) m.color.setRGB(0.72, 0.64, 0.56);
    if (isLeaf) {
      // exported as alphaMode BLEND; render as alpha-tested opaque so leaves write depth
      m.transparent = false;
      m.depthWrite = true;
      m.alphaTest = 0.4;
      m.alphaToCoverage = this.msaa;
      m.side = THREE.DoubleSide;
      m.shadowSide = THREE.DoubleSide;
      m.roughness = 0.8;
      if (m.normalMap) m.normalScale.set(0.7, 0.7);
    } else if (!isStem) {
      // trunks, logs and rocks are closed meshes: skip their back faces (glTF exports them double-sided)
      m.side = THREE.FrontSide;
    }
    if (m.map) m.map.anisotropy = 8;
    m.envMapIntensity = isLeaf ? 0.3 : 0.9;
    if (rec.sway && (isLeaf || isStem || rec.small)) {
      patchFoliage(m, { ...rec.sway, flutter: isLeaf ? rec.sway.flutter : 0, translucency: isLeaf ? rec.sway.translucency : 0, keepNormals: isLeaf });
    } else if (rec.sway && !/rock/.test(src.name)) {
      // trunk + branches bend with the same wind so leaves stay attached
      patchFoliage(m, { sway: rec.sway.sway, bend: rec.sway.bend });
    }
    cache.set(key, m);
    return m;
  }

  update(camera, fogDensity) {
    this.culling.update(camera, fogDensity);
  }

  // push a sphere out of trunks and rocks; returns true on contact
  collide(p, radius) {
    let hit = false;
    const push = (it) => {
      if (p.y > it.top || p.y < (it.base ?? -1e9)) return;
      const dx = p.x - it.x;
      const dz = p.z - it.z;
      const d = Math.hypot(dx, dz);
      const min = it.r + radius;
      if (d < min && d > 1e-4) {
        p.x = it.x + (dx / d) * min;
        p.z = it.z + (dz / d) * min;
        hit = true;
      }
    };
    this.trunks.near(p.x, p.z, 6, push);
    this.rocks.near(p.x, p.z, 6, push);
    return hit;
  }

  inCanopy(p) {
    let inside = false;
    this.crowns.near(p.x, p.z, 16, (c) => {
      if (p.y > c.y0 && p.y < c.y1 && (p.x - c.x) ** 2 + (p.z - c.z) ** 2 < c.r * c.r) {
        inside = true;
        return false;
      }
    });
    return inside;
  }
}
