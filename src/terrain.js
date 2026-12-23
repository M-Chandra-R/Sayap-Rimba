import * as THREE from 'three';

// Splat-mapped terrain: litter (base), moss (R), mud (G, roughness in alpha), rock (B, triplanar).
// Weights come from the Blender vertex colours; wetness near water lowers roughness so banks reflect.
// lite: one texture scale, no normal maps, single-layer rock (about a third of the texture reads)
export function createTerrainMaterial(tex, canopyTex, half, maxAniso, lite = false) {
  for (const t of Object.values(tex)) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = lite ? Math.min(4, maxAniso) : maxAniso;
  }
  for (const k of ['litter', 'moss', 'rock', 'mud']) tex[k].colorSpace = THREE.SRGBColorSpace;

  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 });
  mat.name = 'terrain-splat';
  if (lite) {
    mat.defines = { TERRAIN_LITE: '' };
    mat.customProgramCacheKey = () => 'terrain-lite';
  }
  const uniforms = {
    tLitter: { value: tex.litter }, tLitterN: { value: tex.litterN },
    tMoss: { value: tex.moss }, tMossN: { value: tex.mossN },
    tRock: { value: tex.rock }, tRockN: { value: tex.rockN },
    tMud: { value: tex.mud }, tMudN: { value: tex.mudN },
    tCanopy: { value: canopyTex },
    uHalf: { value: half },
    uWater: { value: 0 },
    uPlateauWater: { value: 30.2 },
  };
  mat.userData.uniforms = uniforms;

  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTWPos;\nvarying vec3 vTWNormal;')
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
        vTWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vTWNormal = normalize(mat3(modelMatrix) * objectNormal);`);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vTWPos;
        varying vec3 vTWNormal;
        uniform sampler2D tLitter, tLitterN, tMoss, tMossN, tRock, tRockN, tMud, tMudN, tCanopy;
        uniform float uHalf, uWater, uPlateauWater;
        // two-scale sampling breaks up visible tiling
        vec4 samp2(sampler2D t, vec2 a, vec2 b, float f) { return mix(texture2D(t, a), texture2D(t, b), f); }`)
      .replace('#include <color_fragment>', '')
      .replace('#include <map_fragment>', `
        vec3 wp = vTWPos;
        vec3 wn = normalize(vTWNormal);
        float camDist = length(wp - cameraPosition);
        float farMix = 0.3 + 0.4 * smoothstep(12.0, 90.0, camDist);
        vec2 uvA = wp.xz * 0.23;
        vec2 uvB = wp.xz * 0.067 + vec2(0.37, 0.71);
        float macro = texture2D(tMoss, wp.xz * 0.0045).g * 2.0;

        vec3 bw = pow(abs(wn), vec3(4.0));
        bw /= (bw.x + bw.y + bw.z);
        vec2 rx = wp.zy * 0.11, ry = wp.xz * 0.11, rz = wp.xy * 0.11;
      #ifdef TERRAIN_LITE
        vec2 uvL = wp.xz * 0.13;
        vec4 cL = texture2D(tLitter, uvL);
        vec4 cM = texture2D(tMoss, uvL * 1.4);
        vec4 cD = texture2D(tMud, uvL * 0.8);
        vec3 nL = vec3(0.0, 0.0, 1.0), nM = nL, nD = nL, nR = nL;
        vec4 cR = texture2D(tRock, rx * 0.5) * bw.x + texture2D(tRock, ry * 0.5) * bw.y + texture2D(tRock, rz * 0.5) * bw.z;
      #else
        vec4 cL = samp2(tLitter, uvA, uvB, farMix);
        vec4 cM = samp2(tMoss, uvA * 1.4, uvB * 1.4, farMix);
        vec4 cD = samp2(tMud, uvA * 0.8, uvB * 0.8, farMix);
        vec3 nL = samp2(tLitterN, uvA, uvB, farMix).xyz * 2.0 - 1.0;
        vec3 nM = samp2(tMossN, uvA * 1.4, uvB * 1.4, farMix).xyz * 2.0 - 1.0;
        vec3 nD = samp2(tMudN, uvA * 0.8, uvB * 0.8, farMix).xyz * 2.0 - 1.0;
        vec4 cR = texture2D(tRock, rx) * bw.x + texture2D(tRock, ry) * bw.y + texture2D(tRock, rz) * bw.z;
        vec3 nR = (texture2D(tRockN, rx).xyz * bw.x + texture2D(tRockN, ry).xyz * bw.y + texture2D(tRockN, rz).xyz * bw.z) * 2.0 - 1.0;
        // a second, much larger projection hides the tile grid on big cliffs
        vec4 cR2 = texture2D(tRock, rx * 0.23 + 0.5) * bw.x + texture2D(tRock, ry * 0.23 + 0.5) * bw.y + texture2D(tRock, rz * 0.23 + 0.5) * bw.z;
        cR = mix(cR, cR2, 0.5);
      #endif
        cR.rgb *= 0.8;
        // ledges and gentler rock faces collect moss
        cR.rgb = mix(cR.rgb, cM.rgb * 0.8, smoothstep(0.45, 0.8, wn.y) * 0.65);

        vec3 sw = clamp(vColor.rgb, 0.0, 1.0);
        float wM = sw.r * clamp(0.5 + macro * 0.6, 0.0, 1.4);
        float wD = sw.g;
        float wR = sw.b;
        float wL = max(0.0, 1.0 - sw.r - sw.g - sw.b) + 0.05;
        // height-based blending: brighter (raised) texels win at the borders
        wM *= 0.4 + dot(cM.rgb, vec3(1.2));
        wD *= 0.6 + (1.0 - cD.a);
        wR *= 0.5 + dot(cR.rgb, vec3(1.0));
        wL *= 0.5 + dot(cL.rgb, vec3(1.0));
        vec4 ww = pow(vec4(wL, wM, wD, wR), vec4(2.0));
        ww /= (ww.x + ww.y + ww.z + ww.w);

        vec3 albedo = cL.rgb * ww.x + cM.rgb * ww.y + cD.rgb * ww.z + cR.rgb * ww.w;
        vec3 tN = nL * ww.x + nM * ww.y + nD * ww.z + nR * ww.w;
        float tRough = 0.93 * ww.x + 0.86 * ww.y + cD.a * ww.z + 0.72 * ww.w;

        // wet banks: darker and glossy so they pick up sky reflections
        float wet = 1.0 - smoothstep(0.1, 1.8, wp.y - uWater);
        // plateau stream banks: the Blender splat marks them as mud
        wet = max(wet, sw.g * step(25.0, wp.y) * (1.0 - smoothstep(0.3, 2.0, abs(wp.y - uPlateauWater))));
        albedo *= mix(1.0, 0.55, wet);
        tRough = mix(tRough, 0.12, wet * 0.9);

        // understorey darkening from the canopy coverage map
        float cov = texture2D(tCanopy, (wp.xz + uHalf) / (2.0 * uHalf)).r;
        albedo *= mix(1.0, 0.5, cov);

        diffuseColor.rgb = albedo;`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp(tRough, 0.04, 1.0);')
      .replace('#include <normal_fragment_maps>', `
        #ifndef TERRAIN_LITE
        {
          vec3 tn = normalize(vec3(tN.xy * 1.15, max(tN.z, 0.15)));
          vec3 T = normalize(vec3(1.0, 0.0, 0.0) - wn * wn.x);
          vec3 B = cross(T, wn);
          vec3 nW = normalize(T * tn.x + B * tn.y + wn * tn.z);
          normal = normalize(mat3(viewMatrix) * nW);
        }
        #endif`);
  };
  return mat;
}

/**
 * Splits the single terrain mesh into a grid of chunks so the main, shadow and reflection
 * cameras each frustum-cull the parts they can't see. Triangles go to the chunk holding their centroid.
 */
export function chunkTerrain(mesh, half, grid = 4) {
  const src = mesh.geometry;
  const index = src.index.array;
  const pos = src.attributes.position;
  const size = (half * 2) / grid;
  const tris = Array.from({ length: grid * grid }, () => []);
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t];
    const b = index[t + 1];
    const c = index[t + 2];
    const cx = (pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3;
    const cz = (pos.getZ(a) + pos.getZ(b) + pos.getZ(c)) / 3;
    const gx = Math.min(grid - 1, Math.max(0, Math.floor((cx + half) / size)));
    const gz = Math.min(grid - 1, Math.max(0, Math.floor((cz + half) / size)));
    tris[gz * grid + gx].push(a, b, c);
  }
  const group = new THREE.Group();
  group.name = 'terrain';
  group.position.copy(mesh.position);
  group.quaternion.copy(mesh.quaternion);
  group.scale.copy(mesh.scale);
  tris.forEach((list, i) => {
    if (!list.length) return;
    const remap = new Map();
    const newIndex = new Uint32Array(list.length);
    list.forEach((v, k) => {
      if (!remap.has(v)) remap.set(v, remap.size);
      newIndex[k] = remap.get(v);
    });
    const g = new THREE.BufferGeometry();
    for (const [name, attr] of Object.entries(src.attributes)) {
      const n = attr.itemSize;
      // copy raw (still normalized) values; getComponent() would denormalize them
      const il = attr.isInterleavedBufferAttribute;
      const raw = il ? attr.data.array : attr.array;
      const stride = il ? attr.data.stride : n;
      const offset = il ? attr.offset : 0;
      const out = new raw.constructor(remap.size * n);
      for (const [old, nw] of remap) {
        for (let j = 0; j < n; j++) out[nw * n + j] = raw[old * stride + offset + j];
      }
      g.setAttribute(name, new THREE.BufferAttribute(out, n, attr.normalized));
    }
    g.setIndex(new THREE.BufferAttribute(newIndex, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    const chunk = new THREE.Mesh(g, mesh.material);
    chunk.name = `terrain_${i}`;
    chunk.castShadow = mesh.castShadow;
    chunk.receiveShadow = mesh.receiveShadow;
    // drawn after trees/rocks so early depth testing skips terrain pixels hidden behind them
    chunk.renderOrder = 1;
    group.add(chunk);
  });
  src.dispose();
  return group;
}

// Canopy coverage grid (0..1), blurred, uploaded as a texture for terrain + plant shading.
export class CanopyMap {
  constructor(size, res = 256) {
    this.size = size;
    this.res = res;
    this.grid = new Float32Array(res * res);
  }

  addCrown(x, z, radius, strength = 1) {
    const { res, size } = this;
    const cell = size / res;
    const cx = (x + size / 2) / cell;
    const cz = (z + size / 2) / cell;
    const rc = radius / cell;
    for (let r = Math.floor(cz - rc); r <= Math.ceil(cz + rc); r++) {
      for (let c = Math.floor(cx - rc); c <= Math.ceil(cx + rc); c++) {
        if (r < 0 || c < 0 || r >= res || c >= res) continue;
        const d = Math.hypot(c - cx, r - cz) / rc;
        if (d < 1) this.grid[r * res + c] += strength * (1 - d * d);
      }
    }
  }

  sample(x, z) {
    const { res, size } = this;
    const c = Math.floor(((x + size / 2) / size) * res);
    const r = Math.floor(((z + size / 2) / size) * res);
    if (r < 0 || c < 0 || r >= res || c >= res) return 0;
    return this.grid[r * res + c];
  }

  finish() {
    const { res } = this;
    let g = this.grid.map((v) => Math.min(v, 1));
    for (let pass = 0; pass < 2; pass++) {
      const o = new Float32Array(res * res);
      for (let r = 0; r < res; r++) {
        for (let c = 0; c < res; c++) {
          let s = 0, n = 0;
          for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
            const rr = r + dr, cc = c + dc;
            if (rr >= 0 && cc >= 0 && rr < res && cc < res) { s += g[rr * res + cc]; n++; }
          }
          o[r * res + c] = s / n;
        }
      }
      g = o;
    }
    this.grid = g;
    const px = new Uint8Array(res * res);
    for (let i = 0; i < px.length; i++) px[i] = Math.min(255, g[i] * 255);
    this.texture = new THREE.DataTexture(px, res, res, THREE.RedFormat, THREE.UnsignedByteType);
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.needsUpdate = true;
    return this.texture;
  }
}
