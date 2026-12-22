import * as THREE from 'three';
import { WEAPON_IDS, LOOT } from './shared/rules.js';

const TMP_M = new THREE.Matrix4();
const TMP_Q = new THREE.Quaternion();
const TMP_V = new THREE.Vector3();
const TMP_S = new THREE.Vector3();
const Z = new THREE.Vector3(0, 0, 1);

function radialTexture(stops) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (const [o, col] of stops) grd.addColorStop(o, col);
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function starTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.translate(64, 64);
  const grd = g.createRadialGradient(0, 0, 0, 0, 0, 60);
  grd.addColorStop(0, 'rgba(255,255,230,1)');
  grd.addColorStop(0.3, 'rgba(255,200,80,0.9)');
  grd.addColorStop(1, 'rgba(255,120,20,0)');
  g.fillStyle = grd;
  for (let i = 0; i < 7; i++) {
    g.rotate((Math.PI * 2) / 7);
    g.beginPath();
    g.moveTo(-9, 0);
    g.lineTo(0, -62 + (i % 2) * 22);
    g.lineTo(9, 0);
    g.fill();
  }
  g.beginPath();
  g.arc(0, 0, 22, 0, Math.PI * 2);
  g.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// Jet flame: a unit cone along +Z (base at 0, tip at 1), flickering hot core to orange tip
const FLAME_VERT = /* glsl */ `
  uniform float uTime, uSeed;
  varying float vT;
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    vT = position.z;
    vec3 p = position;
    float wob = 1.0 + 0.18 * sin(uTime * 41.0 + uSeed + p.z * 9.0) + 0.1 * sin(uTime * 67.0 + uSeed * 2.0);
    p.xy *= wob;
    p.z *= 1.0 + 0.15 * sin(uTime * 53.0 + uSeed);
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    vN = normalize(normalMatrix * normal);
    vV = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }`;
const FLAME_FRAG = /* glsl */ `
  uniform float uPower;
  varying float vT;
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    vec3 hot = vec3(1.0, 0.95, 0.75);
    vec3 mid = vec3(1.0, 0.55, 0.12);
    vec3 tip = vec3(0.9, 0.18, 0.05);
    vec3 col = vT < 0.35 ? mix(hot, mid, vT / 0.35) : mix(mid, tip, (vT - 0.35) / 0.65);
    float rim = pow(abs(dot(vN, vV)), 0.8);
    float a = (1.0 - vT) * rim * uPower;
    gl_FragColor = vec4(col * 1.6, a);
  }`;

export class Arsenal {
  constructor(scene, gltfScene) {
    this.scene = scene;
    this.src = {};
    for (const name of [...WEAPON_IDS.map((w) => `gun_${w}`), 'jetpack', 'pk_ammo', 'pk_armor', 'pk_fuel', 'pk_egg', 'pk_shield', 'pk_heal']) {
      const o = gltfScene.getObjectByName(name);
      if (!o) throw new Error(`weapons.glb: ${name} missing`);
      o.traverse((m) => {
        if (m.isMesh) {
          m.castShadow = true;
          m.receiveShadow = true;
          m.material.side = THREE.FrontSide;
          m.material.envMapIntensity = 1.2;
        }
      });
      this.src[name] = o;
    }
    this.flashTex = starTexture();
    this.glowTex = radialTexture([[0, 'rgba(255,255,255,1)'], [0.3, 'rgba(255,255,255,0.5)'], [1, 'rgba(255,255,255,0)']]);
    this.flameGeo = new THREE.ConeGeometry(0.5, 1, 14, 6, true).rotateX(Math.PI / 2).translate(0, 0, 0.5);
    this.flames = [];
    this.tracers = new TracerPool(scene, 220);
    this.blasts = [];
    this.blastGeo = new THREE.SphereGeometry(1, 24, 16);
    this.shieldGeo = new THREE.SphereGeometry(1, 32, 20);
    this.shieldMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 } },
      vertexShader: `varying vec3 vN; varying vec3 vV; varying vec3 vP;
        void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); vP = position;
        gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform float uTime; varying vec3 vN; varying vec3 vV; varying vec3 vP;
        void main(){ float f = pow(1.0 - abs(dot(vN, vV)), 2.5);
        float bands = 0.5 + 0.5 * sin(vP.y * 18.0 - uTime * 6.0);
        gl_FragColor = vec4(vec3(0.35, 0.95, 1.0) * (0.25 + f * 1.4 + bands * 0.12), 0.18 + f * 0.7); }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    this.time = 0;
  }

  // ---------------------------------------------------------------- models
  gun(w) {
    const g = this.src[`gun_${w}`].clone(true);
    g.userData.weapon = w;
    g.userData.muzzle = g.getObjectByName(`gun_${w}_muzzle`);
    g.userData.barrels = g.getObjectByName('gun_minigun_barrels');
    const flash = new THREE.Sprite(new THREE.SpriteMaterial({
      map: this.flashTex, color: 0xffffff, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    flash.scale.setScalar(0.6);
    flash.visible = false;
    flash.renderOrder = 6;
    g.userData.muzzle.add(flash);
    g.userData.flash = flash;
    g.userData.flashT = 0;
    return g;
  }

  flashGun(g, size = 1) {
    const f = g.userData.flash;
    f.visible = true;
    f.material.rotation = Math.random() * Math.PI * 2;
    f.scale.setScalar((0.5 + Math.random() * 0.35) * size);
    g.userData.flashT = 0.05;
  }

  updateGun(g, dt, spin = 0) {
    if (g.userData.flashT > 0) {
      g.userData.flashT -= dt;
      if (g.userData.flashT <= 0) g.userData.flash.visible = false;
    }
    if (g.userData.barrels) g.userData.barrels.rotation.y += spin * dt;
  }

  muzzleWorld(g, out = new THREE.Vector3()) {
    return g.userData.muzzle.getWorldPosition(out);
  }

  // jetpack with two flame cones that light up with `setJet(pack, power)`
  jetpack() {
    const j = this.src.jetpack.clone(true);
    j.userData.flames = [];
    for (const side of ['L', 'R']) {
      const anchor = j.getObjectByName(`jet_flame_${side}`);
      for (const [r, len, seed] of [[0.06, 0.32, 0], [0.11, 0.55, 3.1]]) {
        const mat = new THREE.ShaderMaterial({
          uniforms: { uTime: { value: 0 }, uSeed: { value: seed + (side === 'L' ? 0 : 7) }, uPower: { value: 0 } },
          vertexShader: FLAME_VERT, fragmentShader: FLAME_FRAG,
          transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
        });
        const f = new THREE.Mesh(this.flameGeo, mat);
        f.userData.base = new THREE.Vector3(r, r, len);
        f.scale.set(r, r, 0.01);
        f.visible = false;
        f.renderOrder = 6;
        f.frustumCulled = false;
        anchor.add(f);
        j.userData.flames.push(f);
        this.flames.push(f);
      }
    }
    j.userData.anchors = [j.getObjectByName('jet_flame_L'), j.getObjectByName('jet_flame_R')];
    j.userData.power = 0;
    return j;
  }

  setJet(j, power, dt) {
    j.userData.power += (power - j.userData.power) * Math.min(1, dt * 12);
    const p = j.userData.power;
    for (const f of j.userData.flames) {
      f.visible = p > 0.02;
      const b = f.userData.base;
      f.scale.set(b.x * (0.6 + p * 0.4), b.y * (0.6 + p * 0.4), b.z * p * (0.9 + Math.random() * 0.2));
      f.material.uniforms.uPower.value = p;
    }
  }

  // ---------------------------------------------------------------- effects
  shieldBubble() {
    const m = new THREE.Mesh(this.shieldGeo, this.shieldMat);
    m.renderOrder = 7;
    m.visible = false;
    return m;
  }

  blast(p, radius = 10) {
    const mat = new THREE.MeshBasicMaterial({ color: 0xffb347, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    const m = new THREE.Mesh(this.blastGeo, mat);
    m.position.copy(p);
    m.scale.setScalar(0.5);
    m.renderOrder = 6;
    this.scene.add(m);
    this.blasts.push({ m, age: 0, life: 0.45, radius });
  }

  tracer(a, b, { color = 0xffd23f, width = 0.08, speed = 520, beam = false } = {}) {
    this.tracers.add(a, b, color, width, speed, beam);
  }

  update(dt) {
    this.time += dt;
    for (const f of this.flames) f.material.uniforms.uTime.value = this.time;
    this.shieldMat.uniforms.uTime.value = this.time;
    this.blasts = this.blasts.filter((b) => {
      b.age += dt;
      const k = b.age / b.life;
      if (k >= 1) {
        this.scene.remove(b.m);
        b.m.material.dispose();
        return false;
      }
      b.m.scale.setScalar(0.5 + b.radius * Math.sqrt(k));
      b.m.material.opacity = 0.8 * (1 - k) * (1 - k);
      return true;
    });
    this.tracers.update(dt);
  }
}

// Bullet streaks: one InstancedMesh, each streak travels from a to b
class TracerPool {
  constructor(scene, max) {
    const geo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0, 0.5);
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    this.mesh = new THREE.InstancedMesh(geo, mat, max);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.renderOrder = 6;
    scene.add(this.mesh);
    this.max = max;
    this.items = [];
    this.col = new THREE.Color();
  }

  add(a, b, color, width, speed, beam) {
    if (this.items.length >= this.max) this.items.shift();
    const len = a.distanceTo(b);
    this.items.push({ a: a.clone(), b: b.clone(), len, color, width, speed, beam, age: 0, life: beam ? 0.35 : len / speed + 0.04 });
  }

  update(dt) {
    let n = 0;
    this.items = this.items.filter((t) => (t.age += dt) < t.life);
    for (const t of this.items) {
      let from;
      let length;
      let w = t.width;
      if (t.beam) {
        from = t.a;
        length = t.len;
        w *= 1 - t.age / t.life;
      } else {
        const head = Math.min(t.len, t.age * t.speed);
        length = Math.min(14, head);
        from = TMP_V.copy(t.b).sub(t.a).normalize().multiplyScalar(head - length).add(t.a);
      }
      TMP_Q.setFromUnitVectors(Z, TMP_S.copy(t.b).sub(t.a).normalize());
      TMP_M.compose(from, TMP_Q, TMP_S.set(w, w, Math.max(0.01, length)));
      this.mesh.setMatrixAt(n, TMP_M);
      this.mesh.setColorAt(n, this.col.set(t.color));
      n++;
    }
    this.mesh.count = n;
    this.mesh.visible = n > 0;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor.needsUpdate = true;
  }
}

// Loot on the map: one InstancedMesh per model part for each loot type, bobbing and spinning
export class LootField {
  constructor(scene, arsenal) {
    this.scene = scene;
    this.items = new Map();
    this.kinds = {};
    const model = (type) => {
      const def = LOOT[type];
      return def.weapon ? arsenal.src[`gun_${def.weapon}`] : arsenal.src[`pk_${type}`];
    };
    for (const type of Object.keys(LOOT)) {
      const root = model(type);
      root.updateMatrixWorld(true);
      const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
      const parts = [];
      root.traverse((o) => {
        if (!o.isMesh) return;
        const g = o.geometry.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
        parts.push({ g, m: o.material });
      });
      const max = LOOT[type].count * 2 + 40;
      const attr = new THREE.InstancedBufferAttribute(new Float32Array(max * 16), 16).setUsage(THREE.DynamicDrawUsage);
      const meshes = parts.map(({ g, m }) => {
        const im = new THREE.InstancedMesh(g, m, max);
        im.instanceMatrix = attr;
        im.frustumCulled = false;
        im.castShadow = true;
        im.count = 0;
        scene.add(im);
        return im;
      });
      this.kinds[type] = { attr, meshes, max, scale: LOOT[type].weapon ? 1.5 : 1.7 };
    }
    // light pillars so loot can be spotted from the air
    const alpha = (() => {
      const c = document.createElement('canvas');
      c.width = 4;
      c.height = 64;
      const g = c.getContext('2d');
      const grd = g.createLinearGradient(0, 0, 0, 64);
      grd.addColorStop(0, 'rgba(255,255,255,0)');
      grd.addColorStop(1, 'rgba(255,255,255,1)');
      g.fillStyle = grd;
      g.fillRect(0, 0, 4, 64);
      return new THREE.CanvasTexture(c);
    })();
    const beamGeo = new THREE.CylinderGeometry(0.35, 0.35, 22, 8, 1, true).translate(0, 11, 0);
    const beamMat = new THREE.MeshBasicMaterial({ alphaMap: alpha, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    this.beams = new THREE.InstancedMesh(beamGeo, beamMat, 512);
    this.beams.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(512 * 3), 3);
    this.beams.frustumCulled = false;
    this.beams.count = 0;
    this.beams.renderOrder = 4;
    scene.add(this.beams);
    this.beamColors = { ammo: 0xffd23f, armor: 0x4a8bff, fuel: 0xff5a2a, egg: 0xfff3c4, shield: 0x40f0ff, heal: 0xff7ab0, shotgun: 0xc58cff, sniper: 0xc58cff, minigun: 0xc58cff };
    this.time = 0;
    this.col = new THREE.Color();
  }

  set(list) {
    this.items.clear();
    for (const p of list) this.add(p);
  }

  add(p) {
    this.items.set(p.id, { ...p, pos: new THREE.Vector3(p.x, p.y, p.z), ph: Math.random() * 6 });
  }

  remove(id) {
    const it = this.items.get(id);
    this.items.delete(id);
    return it;
  }

  nearest(pos, radius) {
    const out = [];
    for (const it of this.items.values()) if (it.pos.distanceToSquared(pos) < radius * radius) out.push(it);
    return out;
  }

  update(dt, camPos, visible = true) {
    this.time += dt;
    const counts = {};
    for (const k of Object.keys(this.kinds)) counts[k] = 0;
    let nb = 0;
    const R2 = 260 * 260;
    if (visible) {
      for (const it of this.items.values()) {
        const dx = it.pos.x - camPos.x;
        const dz = it.pos.z - camPos.z;
        if (dx * dx + dz * dz > R2) continue;
        const kind = this.kinds[it.type];
        if (!kind || counts[it.type] >= kind.max) continue;
        TMP_V.copy(it.pos);
        TMP_V.y += Math.sin(this.time * 2 + it.ph) * 0.25;
        TMP_Q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, this.time * 1.3 + it.ph);
        TMP_M.compose(TMP_V, TMP_Q, TMP_S.setScalar(kind.scale));
        TMP_M.toArray(kind.attr.array, counts[it.type] * 16);
        counts[it.type]++;
        if (nb < 512) {
          TMP_M.compose(it.pos, TMP_Q.identity(), TMP_S.setScalar(1));
          this.beams.setMatrixAt(nb, TMP_M);
          this.beams.setColorAt(nb, this.col.set(this.beamColors[it.type] ?? 0xffffff));
          nb++;
        }
      }
    }
    for (const [type, kind] of Object.entries(this.kinds)) {
      for (const m of kind.meshes) {
        m.count = counts[type];
        m.visible = counts[type] > 0;
      }
      kind.attr.needsUpdate = true;
    }
    this.beams.count = nb;
    this.beams.visible = nb > 0;
    this.beams.instanceMatrix.needsUpdate = true;
    this.beams.instanceColor.needsUpdate = true;
  }

  clear() {
    this.items.clear();
  }
}
