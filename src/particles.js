import * as THREE from 'three';

const VERT = /* glsl */ `
  attribute float aSize;
  attribute float aAlpha;
  attribute vec3 aColor;
  varying float vAlpha;
  varying vec3 vColor;
  #include <fog_pars_vertex>
  void main() {
    vAlpha = aAlpha;
    vColor = aColor;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    gl_PointSize = aSize * (300.0 / -mvPosition.z);
    #include <fog_vertex>
  }`;

const FRAG = /* glsl */ `
  uniform sampler2D tSprite;
  varying float vAlpha;
  varying vec3 vColor;
  #include <fog_pars_fragment>
  void main() {
    vec4 s = texture2D(tSprite, gl_PointCoord);
    gl_FragColor = vec4(vColor, s.a * vAlpha);
    #include <colorspace_fragment>
    #include <fog_fragment>
  }`;

function sprite(kind) {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  if (kind === 'leaf') {
    g.translate(32, 32);
    g.rotate(0.6);
    g.fillStyle = '#fff';
    g.beginPath();
    g.ellipse(0, 0, 26, 11, 0, 0, Math.PI * 2);
    g.fill();
  } else {
    const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grd.addColorStop(0, 'rgba(255,255,255,1)');
    grd.addColorStop(0.25, 'rgba(255,255,255,0.7)');
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, 64, 64);
  }
  return new THREE.CanvasTexture(c);
}

// Fixed-size CPU particle pool rendered as one Points draw call
export class ParticlePool {
  constructor(scene, max, { kind = 'soft', additive = false } = {}) {
    this.max = max;
    this.items = [];
    this.geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(max * 3);
    this.size = new Float32Array(max);
    this.alpha = new Float32Array(max);
    this.color = new Float32Array(max * 3);
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1));
    this.geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1));
    this.geo.setAttribute('aColor', new THREE.BufferAttribute(this.color, 3));
    this.mat = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { tSprite: { value: null } }]),
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      fog: true,
    });
    this.mat.uniforms.tSprite.value = sprite(kind);
    this.points = new THREE.Points(this.geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
    scene.add(this.points);
  }

  spawn(p, v, { life = 1, size = 1, color = [1, 1, 1], alpha = 1, gravity = 0, drag = 0, sway = 0 } = {}) {
    if (this.items.length >= this.max) this.items.shift();
    this.items.push({ p: p.clone(), v: v.clone(), life, age: 0, size, color, alpha, gravity, drag, sway, ph: Math.random() * 6 });
  }

  update(dt) {
    const keep = [];
    for (const it of this.items) {
      it.age += dt;
      if (it.age >= it.life) continue;
      it.v.y -= it.gravity * dt;
      it.v.multiplyScalar(Math.exp(-it.drag * dt));
      if (it.sway) {
        it.v.x += Math.sin(it.age * 3 + it.ph) * it.sway * dt;
        it.v.z += Math.cos(it.age * 2.6 + it.ph) * it.sway * dt;
      }
      it.p.addScaledVector(it.v, dt);
      keep.push(it);
    }
    this.items = keep;
    for (let i = 0; i < this.max; i++) {
      const it = this.items[i];
      if (!it) {
        this.alpha[i] = 0;
        this.size[i] = 0;
        continue;
      }
      const k = it.age / it.life;
      this.pos.set([it.p.x, it.p.y, it.p.z], i * 3);
      this.size[i] = it.size * (1 - k * 0.3);
      this.alpha[i] = it.alpha * Math.min(1, (1 - k) * 2) * Math.min(1, it.age * 8);
      this.color.set(it.color, i * 3);
    }
    for (const a of ['position', 'aSize', 'aAlpha', 'aColor']) this.geo.attributes[a].needsUpdate = true;
  }
}

// Ambient sun motes (day) and fireflies (dusk) that wrap around the camera
export class Ambient {
  constructor(scene, count = 260) {
    this.count = count;
    this.pool = new ParticlePool(scene, count, { additive: true });
    this.seed = [];
    for (let i = 0; i < count; i++) {
      this.seed.push({ x: Math.random(), y: Math.random(), z: Math.random(), ph: Math.random() * 10, sp: 0.3 + Math.random() });
    }
    this.time = 0;
  }

  update(dt, cam, fireflies, hf) {
    this.time += dt;
    const P = this.pool;
    const R = 38;
    for (let i = 0; i < this.count; i++) {
      const s = this.seed[i];
      const t = this.time * 0.1 * s.sp;
      let x = s.x * 2 * R + Math.sin(t + s.ph) * 3;
      let z = s.z * 2 * R + Math.cos(t * 0.8 + s.ph) * 3;
      // wrap into a box centred on the camera
      x = cam.x + (((x - cam.x) % (2 * R)) + 2 * R) % (2 * R) - R;
      z = cam.z + (((z - cam.z) % (2 * R)) + 2 * R) % (2 * R) - R;
      const ground = hf.get(x, z);
      const y = Math.max(ground, 0) + 0.5 + s.y * (fireflies > 0.5 ? 5 : 14) + Math.sin(this.time * s.sp + s.ph) * 0.4;
      P.pos.set([x, y, z], i * 3);
      if (fireflies > 0.01) {
        const blink = Math.max(0, Math.sin(this.time * (1.5 + s.sp) + s.ph * 3));
        P.size[i] = 0.35;
        P.alpha[i] = blink * blink * fireflies;
        P.color.set([0.75, 1.0, 0.35], i * 3);
      } else {
        P.size[i] = 0.07;
        P.alpha[i] = 0.35;
        P.color.set([1.0, 0.95, 0.75], i * 3);
      }
    }
    for (const a of ['position', 'aSize', 'aAlpha', 'aColor']) P.geo.attributes[a].needsUpdate = true;
  }
}
