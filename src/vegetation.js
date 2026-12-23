import * as THREE from 'three';
import { mulberry32, SpatialHash } from './util.js';
import { patchFoliage, foliageUniforms } from './foliage.js';
import { CullingSystem, InstanceSet, LAYER } from './culling.js';

// LOD switch distances in metres (LOD0 below the first, LOD1 below the second, LOD2 beyond)
const LOD_DIST = {
  giant: [90, 230], mid: [65, 170], canopy: [55, 150], palm: [60, 160],
  bush: [30], fern: [28], taro: [30], log: [45, 120], rock: [50, 140],
};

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
  // prof: the render profile from perf.js (density, LOD scale, grass budget, shadow box)
  constructor(scene, hf, canopy, prof, plateauH) {
    this.scene = scene;
    this.hf = hf;
    this.canopy = canopy;
    this.density = prof.vegDensity;
    this.msaa = prof.msaa || prof.tier === 'high'; // alpha-to-coverage needs MSAA
    this.lodScale = prof.lodScale;
    this.plateauH = plateauH;
    this.culling = new CullingSystem(hf, prof.shadowExtent * Math.SQRT2);
    this.trunks = new SpatialHash(20);
    this.rocks = new SpatialHash(20);
    this.crowns = new SpatialHash(30);
    this.placed = {};
    this.group = new THREE.Group();
    this.group.name = 'vegetation';
    scene.add(this.group);
    this.grassCfg = prof.grass; // clumps kept around the camera, the side of their square (m), blades per clump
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
    this.grass = new GrassField(this.hf, this.canopy, this.plateauH, this.streamPts, this.grassCfg);
    this.group.add(this.grass.mesh);
  }

  // plateau stream path (for keeping grass out of its water); set before build()
  setStream(points) {
    this.streamPts = points;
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
    this.grass?.update(camera);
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

const GRASS_VERT_HEAD = /* glsl */ `
  attribute vec4 aClump; // x, z inside the wrap square, rotation, scale
  attribute float aTip; // 0 at the root, 1 at the blade tip
  uniform highp sampler2D uGround; // r = height, g = density, b = canopy shade
  uniform float uGN, uGStep, uGHalf, uSize, uTime, uWind;
  uniform vec3 uCam;
  varying float vTip;
  varying float vShade;
  varying float vHue;
  vec4 groundAt(vec2 p) {
    vec2 f = (p + uGHalf) / uGStep;
    vec2 i = clamp(floor(f), vec2(0.0), vec2(uGN - 2.0));
    vec2 t = clamp(f - i, 0.0, 1.0);
    ivec2 c = ivec2(i);
    vec4 a = texelFetch(uGround, c, 0);
    vec4 b = texelFetch(uGround, c + ivec2(1, 0), 0);
    vec4 d = texelFetch(uGround, c + ivec2(0, 1), 0);
    vec4 e = texelFetch(uGround, c + ivec2(1, 1), 0);
    return mix(mix(a, b, t.x), mix(d, e, t.x), t.y);
  }`;

const GRASS_VERT_BODY = /* glsl */ `
  // each clump keeps its world spot and wraps to the far side as the camera moves on
  vec2 rel = mod(aClump.xy - uCam.xz + 0.5 * uSize, uSize) - 0.5 * uSize;
  vec2 wp = uCam.xz + rel;
  vec4 g = groundAt(wp);
  float hash = fract(sin(dot(aClump.xy, vec2(12.9898, 78.233))) * 43758.5453);
  float fade = 1.0 - smoothstep(0.22 * uSize, 0.5 * uSize, length(rel));
  float s = aClump.w * fade * step(hash, g.g);
  float ca = cos(aClump.z);
  float sa = sin(aClump.z);
  vec3 p = position;
  p.xz = mat2(ca, -sa, sa, ca) * p.xz;
  p *= s;
  float ph = wp.x * 0.23 + wp.y * 0.19;
  float w = (sin(uTime * 1.7 + ph) * 0.65 + sin(uTime * 3.3 + ph * 1.9) * 0.35) * uWind;
  float bend = aTip * aTip * s;
  p.x += w * 0.16 * bend;
  p.z += w * 0.09 * bend;
  vec3 transformed = vec3(wp.x, g.r - 0.04, wp.y) + p;
  vTip = aTip;
  vShade = g.b;
  vHue = hash;`;

const GRASS_FRAG = /* glsl */ `
  #include <color_fragment>
  vec3 gRoot = vec3(0.022, 0.045, 0.012);
  vec3 gTip = mix(vec3(0.13, 0.25, 0.05), vec3(0.24, 0.26, 0.07), vHue * 0.6);
  diffuseColor.rgb = mix(gRoot, gTip, smoothstep(0.0, 1.0, vTip)) * (1.0 - 0.45 * vShade) * (0.85 + 0.3 * vHue);`;

const GRASS_TILES = 4; // the wrap square is drawn as 4x4 tiles so the ones behind the camera can be skipped

/**
 * Dense grass carpet around the camera: instanced grass clumps placed on the heightfield in
 * the vertex shader. Clumps wrap around a square that follows the camera, thin out under the
 * canopy, and skip water, cliffs and the plateau stream.
 */
class GrassField {
  constructor(hf, canopy, plateauH, stream, { count, size, blades = 7 }) {
    this.hf = hf;
    this.size = size;
    const blade = GrassField.clump(blades);
    // jittered grid so the carpet has no gaps or clusters; each clump goes to the tile it sits in
    const side = Math.ceil(Math.sqrt(count));
    const cell = size / side;
    const T = GRASS_TILES;
    const R = mulberry32(777);
    const perTile = Array.from({ length: T * T }, () => []);
    for (let i = 0; i < side * side; i++) {
      const x = ((i % side) + R()) * cell;
      const z = (Math.floor(i / side) + R()) * cell;
      const t = Math.min(T - 1, Math.floor((z / size) * T)) * T + Math.min(T - 1, Math.floor((x / size) * T));
      perTile[t].push(x, z, R() * Math.PI * 2, 0.7 + R() * 0.65);
    }

    this.uniforms = {
      uGround: { value: GrassField.groundTexture(hf, canopy, plateauH, stream) },
      uGN: { value: hf.n }, uGStep: { value: hf.step }, uGHalf: { value: hf.half },
      uSize: { value: size }, uCam: { value: new THREE.Vector3() },
      uTime: foliageUniforms.uTime, uWind: foliageUniforms.uWind,
    };
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0, side: THREE.DoubleSide, envMapIntensity: 0.35 });
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${GRASS_VERT_HEAD}`)
        .replace('#include <begin_vertex>', GRASS_VERT_BODY);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vTip;\nvarying float vShade;\nvarying float vHue;')
        .replace('#include <color_fragment>', GRASS_FRAG);
    };
    mat.customProgramCacheKey = () => 'grass-field';
    this.mesh = new THREE.Group();
    this.mesh.name = 'grass';
    this.tiles = perTile.map((data, t) => {
      const geo = new THREE.InstancedBufferGeometry();
      geo.setAttribute('position', blade.position);
      geo.setAttribute('normal', blade.normal);
      geo.setAttribute('aTip', blade.tip);
      geo.setIndex(blade.index);
      geo.setAttribute('aClump', new THREE.InstancedBufferAttribute(new Float32Array(data), 4));
      geo.instanceCount = data.length / 4;
      geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
      const m = new THREE.Mesh(geo, mat);
      m.name = `grass:${t}`;
      m.frustumCulled = false; // culled per tile in update()
      m.receiveShadow = true;
      m.layers.set(LAYER.MAIN_ONLY); // not in the water reflection
      this.mesh.add(m);
      return { mesh: m, x0: (t % T) * (size / T), z0: Math.floor(t / T) * (size / T) };
    });
    this.frustum = new THREE.Frustum();
    this.projView = new THREE.Matrix4();
    this.box = new THREE.Box3();
  }

  // curved, tapered blades leaning out from one root, ~0.9 m across; the light clump has fewer, wider, flatter blades
  static clump(blades = 7) {
    const R = mulberry32(4242);
    const pos = [];
    const tip = [];
    const idx = [];
    const light = blades < 7;
    const levels = light ? [0, 0.55] : [0, 0.4, 0.75];
    for (let b = 0; b < blades; b++) {
      const a = R() * Math.PI * 2;
      const r = Math.sqrt(R()) * 0.32;
      const ox = Math.cos(a) * r;
      const oz = Math.sin(a) * r;
      const h = 0.45 + R() * 0.5;
      const lean = 0.12 + R() * 0.28;
      const la = a + (R() - 0.5) * 1.2; // lean roughly outward
      const face = R() * Math.PI; // blade facing
      const fx = Math.cos(face);
      const fz = Math.sin(face);
      const wdt = (0.035 + R() * 0.025) * (light ? 1.5 : 1);
      const base = pos.length / 3;
      for (const t of levels) {
        const cx = ox + Math.cos(la) * lean * t * t;
        const cz = oz + Math.sin(la) * lean * t * t;
        const w = wdt * (1 - t * 0.8);
        pos.push(cx - fx * w, h * t, cz - fz * w, cx + fx * w, h * t, cz + fz * w);
        tip.push(t, t);
      }
      pos.push(ox + Math.cos(la) * lean, h, oz + Math.sin(la) * lean);
      tip.push(1);
      for (let l = 0; l < levels.length - 1; l++) {
        const i = base + l * 2;
        idx.push(i, i + 1, i + 2, i + 1, i + 3, i + 2);
      }
      const last = base + (levels.length - 1) * 2;
      idx.push(last, last + 1, last + 2);
    }
    const nrm = new Float32Array(pos.length);
    for (let i = 1; i < nrm.length; i += 3) nrm[i] = 1; // lit like the ground it grows from
    return {
      position: new THREE.Float32BufferAttribute(pos, 3),
      normal: new THREE.BufferAttribute(nrm, 3),
      tip: new THREE.Float32BufferAttribute(tip, 1),
      index: idx,
    };
  }

  // height + where grass may grow, one texel per heightfield sample
  static groundTexture(hf, canopy, plateauH, stream) {
    const n = hf.n;
    const out = new Float32Array(n * n * 4);
    const segs = [];
    for (let i = 0; stream && i < stream.length - 1; i++) segs.push([stream[i], stream[i + 1]]);
    const nearStream = (x, z, r) => segs.some(([a, b]) => {
      const dx = b[0] - a[0];
      const dz = b[2] - a[2];
      const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[2]) * dz) / (dx * dx + dz * dz || 1)));
      return Math.hypot(x - a[0] - dx * t, z - a[2] - dz * t) < r;
    });
    const ss = (a, b, v) => {
      const t = Math.max(0, Math.min(1, (v - a) / (b - a)));
      return t * t * (3 - 2 * t);
    };
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const i = r * n + c;
        const x = -hf.half + c * hf.step;
        const z = -hf.half + r * hf.step;
        const h = hf.data[i];
        let d = 0;
        let cov = 0;
        if (h > hf.water + 0.15) {
          d = 1 - ss(0.5, 0.95, hf.slope(x, z));
          if (h > plateauH - 5 && h < plateauH + 0.5 && nearStream(x, z, 5.5)) d = 0;
          cov = Math.min(1, canopy.sample(x, z));
          d *= 1 - 0.5 * cov;
        }
        out[i * 4] = h;
        out[i * 4 + 1] = d;
        out[i * 4 + 2] = cov;
        out[i * 4 + 3] = 1;
      }
    }
    const tex = new THREE.DataTexture(out, n, n, THREE.RGBAFormat, THREE.FloatType);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.needsUpdate = true;
    return tex;
  }

  update(camera) {
    const cam = camera.position;
    this.uniforms.uCam.value.copy(cam);
    // nothing to see from high up: skip the draw entirely
    const ground = Math.max(this.hf.get(cam.x, cam.z), this.hf.water);
    this.mesh.visible = cam.y - ground < 90;
    if (!this.mesh.visible) return;
    camera.updateMatrixWorld();
    this.projView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projView);
    const S = this.size;
    const ts = S / GRASS_TILES;
    // a tile's clumps sit at rel = wrap(x - cam): one interval, or two when it crosses the wrap edge
    const spans = (x0, c) => {
      const a = ((((x0 - c + 0.5 * S) % S) + S) % S) - 0.5 * S;
      return a + ts <= 0.5 * S ? [[a, a + ts]] : [[a, 0.5 * S], [-0.5 * S, a + ts - S]];
    };
    for (const t of this.tiles) {
      let seen = false;
      for (const [xa, xb] of spans(t.x0, cam.x)) {
        for (const [za, zb] of spans(t.z0, cam.z)) {
          this.box.min.set(cam.x + xa - 1, ground - 60, cam.z + za - 1);
          this.box.max.set(cam.x + xb + 1, ground + 60, cam.z + zb + 1);
          if (this.frustum.intersectsBox(this.box)) seen = true;
        }
      }
      t.mesh.visible = seen;
    }
  }
}
