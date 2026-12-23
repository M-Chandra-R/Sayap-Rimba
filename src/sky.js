import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { foliageUniforms } from './foliage.js';
import { LAYER } from './culling.js';

// elevation/azimuth in degrees; colours are linear RGB
export const TIMES = [
  { name: 'Pagi', el: 11, az: 95, sun: [1.0, 0.78, 0.55], sunI: 2.6, hemiSky: [0.55, 0.65, 0.75], hemiGround: [0.18, 0.16, 0.1], hemiI: 0.3,
    fog: [0.5, 0.56, 0.55], fogD: 0.0036, turb: 6, ray: 1.8, mie: 0.006, clouds: 0.35, exposure: 0.85, env: 0.17, fireflies: 0, skyGain: 0.7 },
  { name: 'Siang', el: 55, az: 150, sun: [1.0, 0.95, 0.88], sunI: 3.7, hemiSky: [0.6, 0.72, 0.85], hemiGround: [0.2, 0.17, 0.1], hemiI: 0.26,
    fog: [0.46, 0.55, 0.62], fogD: 0.0016, turb: 3.5, ray: 1.1, mie: 0.004, clouds: 0.45, exposure: 0.8, env: 0.16, fireflies: 0, skyGain: 0.45 },
  { name: 'Sore', el: 9, az: 265, sun: [1.0, 0.62, 0.32], sunI: 2.9, hemiSky: [0.62, 0.55, 0.55], hemiGround: [0.2, 0.13, 0.08], hemiI: 0.32,
    fog: [0.66, 0.5, 0.38], fogD: 0.0028, turb: 8, ray: 2.6, mie: 0.012, clouds: 0.4, exposure: 0.9, env: 0.22, fireflies: 0.3, skyGain: 0.8 },
  { name: 'Senja', el: 1.2, az: 278, sun: [1.0, 0.42, 0.22], sunI: 0.8, hemiSky: [0.28, 0.3, 0.48], hemiGround: [0.07, 0.06, 0.08], hemiI: 0.6,
    fog: [0.3, 0.21, 0.24], horizon: 0.55, fogD: 0.0034, turb: 5, ray: 3.2, mie: 0.006, clouds: 0.0, exposure: 1.05, env: 0.5, fireflies: 1, skyGain: 0.85 },
];

const lerpArr = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const STORM_FOG = new THREE.Color(0.11, 0.12, 0.15);
const FLASH_FOG = new THREE.Color(0.75, 0.8, 0.95);

export class SkySystem {
  constructor(renderer, scene, prof) {
    this.renderer = renderer;
    // lower tiers redraw the shadow map every other frame
    this.shadowEvery = prof.shadowEvery ?? 1;
    this.shadowFrame = 0;
    renderer.shadowMap.autoUpdate = this.shadowEvery === 1;
    this.scene = scene;
    this.sky = new Sky();
    this.sky.scale.setScalar(5000);
    this.sky.frustumCulled = false;
    const u = this.sky.material.uniforms;
    u.cloudScale.value = 0.00025;
    u.cloudSpeed.value = 0.00004;
    u.cloudDensity.value = 0.45;
    this.fogColor = new THREE.Color();
    // blend the sky into fog colour at the horizon so distant terrain melts into it
    this.sky.material.uniforms.uFogColor = { value: this.fogColor };
    // visible sky only; the env-map sky stays at full radiance for lighting
    this.sky.material.uniforms.uSkyGain = { value: 1 };
    this.sky.material.uniforms.uHorizon = { value: 0.22 };
    this.sky.material.fragmentShader = this.sky.material.fragmentShader
      .replace('uniform float time;', 'uniform float time;\nuniform vec3 uFogColor;\nuniform float uSkyGain, uHorizon;')
      .replace('gl_FragColor = vec4( texColor, 1.0 );', 'gl_FragColor = vec4( texColor * uSkyGain, 1.0 );')
      .replace('#include <colorspace_fragment>', `#include <colorspace_fragment>
        gl_FragColor.rgb = mix(uFogColor, gl_FragColor.rgb, smoothstep(-0.03, uHorizon, direction.y));`);
    scene.add(this.sky);

    this.sun = new THREE.DirectionalLight(0xffffff, 3);
    const sm = prof.shadowMap ?? 4096;
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(sm, sm);
    const sc = this.sun.shadow.camera;
    this.shadowExtent = prof.shadowExtent ?? 95;
    sc.left = -this.shadowExtent;
    sc.right = this.shadowExtent;
    sc.top = this.shadowExtent;
    sc.bottom = -this.shadowExtent;
    sc.near = 1;
    sc.far = 600;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.04;
    // shadow pass also draws the shadow-only proxies of plants outside the view
    sc.layers.enable(LAYER.SHADOW_ONLY);
    scene.add(this.sun);
    scene.add(this.sun.target);

    this.hemi = new THREE.HemisphereLight(0xffffff, 0x333322, 1);
    scene.add(this.hemi);

    scene.fog = new THREE.FogExp2(0xffffff, 0.003);
    this.sunDir = new THREE.Vector3();
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.envScene = new THREE.Scene();
    this.envSky = new Sky();
    this.envSky.scale.setScalar(1000);
    this.envScene.add(this.envSky);
    this.envRT = null;

    this.index = 1;
    this.from = TIMES[1];
    this.to = TIMES[1];
    this.t = 1;
    this.envTimer = 0;
    this.state = { ...TIMES[1] };
    this.storm = 0; // 0..1 heavy-weather darkening
    this.flash = 0; // lightning flash, decays fast
    this.stormApplied = false;
    this.apply(TIMES[1]);
    this.rebuildEnv();
  }

  setStorm(level, flash = 0) {
    this.storm = level;
    this.flash = Math.max(this.flash, flash);
  }

  // dark, foggy, overcast on top of the current time of day (the env map is left alone)
  applyStorm(dt) {
    this.flash = Math.max(0, this.flash - dt * 5);
    const w = this.storm;
    const f = this.flash;
    if (w <= 0 && f <= 0) {
      if (this.stormApplied) this.apply(this.state);
      this.stormApplied = false;
      return;
    }
    this.stormApplied = true;
    const p = this.state;
    this.sun.intensity = p.sunI * (1 - 0.85 * w) + f * 4;
    this.hemi.intensity = p.hemiI * (1 - 0.35 * w) + f * 1.2;
    this.fogColor.setRGB(...p.fog).lerp(STORM_FOG, w * 0.85);
    if (f > 0) this.fogColor.lerp(FLASH_FOG, f * 0.6);
    this.scene.fog.color.copy(this.fogColor);
    this.scene.fog.density = p.fogD * (1 + 2.2 * w);
    this.renderer.toneMappingExposure = p.exposure * (1 - 0.3 * w) + f * 0.4;
    this.scene.environmentIntensity = p.env * (1 - 0.5 * w);
    const u = this.sky.material.uniforms;
    u.uSkyGain.value = (p.skyGain ?? 1) * (1 - 0.85 * w) + f * 0.9;
    u.cloudCoverage.value = p.clouds + (0.95 - p.clouds) * w;
  }

  get name() {
    return TIMES[this.index].name;
  }

  setTime(i) {
    this.index = ((i % TIMES.length) + TIMES.length) % TIMES.length;
    this.from = { ...this.state };
    this.to = TIMES[this.index];
    this.t = 0;
  }

  next() {
    this.setTime(this.index + 1);
    return this.name;
  }

  apply(p) {
    this.state = p;
    const el = THREE.MathUtils.degToRad(p.el);
    const az = THREE.MathUtils.degToRad(p.az);
    this.sunDir.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)).normalize();
    for (const s of [this.sky, this.envSky]) {
      const u = s.material.uniforms;
      u.sunPosition.value.copy(this.sunDir);
      u.rayleigh.value = p.ray;
      u.mieCoefficient.value = (p.mie * p.turb) / 2;
      u.cloudCoverage.value = p.clouds;
    }
    // light comes from above the horizon even at dusk (moonlight)
    this.lightDir = this.sunDir.clone();
    if (this.lightDir.y < 0.25) this.lightDir.y = 0.25 + (0.25 - this.lightDir.y) * 1.5;
    this.lightDir.normalize();
    this.sun.color.setRGB(...p.sun);
    this.sun.intensity = p.sunI;
    this.hemi.color.setRGB(...p.hemiSky);
    this.hemi.groundColor.setRGB(...p.hemiGround);
    this.hemi.intensity = p.hemiI;
    this.sky.material.uniforms.uSkyGain.value = p.skyGain ?? 1;
    this.sky.material.uniforms.uHorizon.value = p.horizon ?? 0.22;
    this.fogColor.setRGB(...p.fog);
    this.scene.fog.color.copy(this.fogColor);
    this.scene.fog.density = p.fogD;
    this.renderer.toneMappingExposure = p.exposure;
    this.scene.environmentIntensity = p.env;
    foliageUniforms.uSunDir.value.copy(this.lightDir);
    foliageUniforms.uSunColor.value.setRGB(...p.sun).multiplyScalar(Math.min(1, p.sunI / 2.5));
  }

  rebuildEnv() {
    const u = this.envSky.material.uniforms;
    u.showSunDisc.value = 0;
    const rt = this.pmrem.fromScene(this.envScene, 0, 0.1, 2000);
    if (this.envRT) this.envRT.dispose();
    this.envRT = rt;
    this.scene.environment = rt.texture;
  }

  update(dt, focus) {
    if (this.t < 1) {
      this.t = Math.min(1, this.t + dt / 2.5);
      const k = this.t * this.t * (3 - 2 * this.t);
      const a = this.from;
      const b = this.to;
      const mixed = { ...b };
      for (const key of Object.keys(b)) {
        if (typeof b[key] === 'number' && typeof a[key] === 'number') {
          if (key === 'az') {
            let d = ((b.az - a.az + 540) % 360) - 180;
            mixed.az = a.az + d * k;
          } else mixed[key] = a[key] + (b[key] - a[key]) * k;
        } else if (Array.isArray(b[key])) mixed[key] = lerpArr(a[key], b[key], k);
      }
      this.apply(mixed);
      this.envTimer += dt;
      if (this.envTimer > 0.6 || this.t >= 1) {
        this.envTimer = 0;
        this.rebuildEnv();
      }
    }
    this.applyStorm(dt);
    this.sky.material.uniforms.time.value += dt;
    if (this.shadowEvery > 1) {
      // the map and the light only move together, so a skipped frame reuses a consistent pair
      if (this.shadowFrame++ % this.shadowEvery) return;
      this.renderer.shadowMap.needsUpdate = true;
    }
    // shadow frustum follows the player, snapped to texels to avoid shimmering
    const texel = (this.shadowExtent * 2) / this.sun.shadow.mapSize.x;
    const fx = Math.round(focus.x / texel) * texel;
    const fz = Math.round(focus.z / texel) * texel;
    this.sun.target.position.set(fx, focus.y, fz);
    this.sun.position.set(fx, focus.y, fz).addScaledVector(this.lightDir, 300);
    this.sun.target.updateMatrixWorld();
  }

  get ambientLevel() {
    return Math.min(1.1, 0.35 + this.state.sunI * 0.25);
  }

  get fireflies() {
    return this.state.fireflies;
  }
}
