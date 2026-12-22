import * as THREE from 'three';
import { mulberry32 } from './util.js';

const V = (a) => new THREE.Vector3(a[0], a[1], a[2]);

// Picks memorable spots around the map for the 12 golden feathers
function featherSpots(world, hf, veg) {
  const R = mulberry32(77);
  const spots = [];
  const top = V(world.waterfall.top);
  const lake = V(world.lake.center);
  const out = lake.clone().sub(top).setY(0).normalize();
  spots.push({ p: top.clone().addScaledVector(out, 7).setY(top.y * 0.5), hint: 'di depan air terjun' });
  const st = world.stream;
  spots.push({ p: V(st[Math.floor(st.length * 0.4)]).add(new THREE.Vector3(0, 1.6, 0)), hint: 'di atas sungai dataran tinggi' });
  spots.push({ p: lake.clone().add(new THREE.Vector3(-18, 1.8, 22)), hint: 'di atas permukaan danau' });

  // three emergent tree crowns far apart
  const giants = [...(veg.placed.giant || [])].sort((a, b) => b.sc - a.sc);
  const chosen = [];
  for (const g of giants) {
    if (chosen.length >= 3) break;
    if (chosen.every((c) => Math.hypot(c.x - g.x, c.z - g.z) > 150)) chosen.push(g);
  }
  for (const g of chosen) spots.push({ p: new THREE.Vector3(g.x, g.h + 31 * g.sc, g.z), hint: 'di puncak pohon raksasa' });

  // deep under the canopy
  let best = null;
  for (let i = 0; i < 400; i++) {
    const x = (R() * 2 - 1) * 250;
    const z = (R() * 2 - 1) * 250;
    const h = hf.get(x, z);
    if (h < 1.5 || h > 25) continue;
    const c = veg.canopy.sample(x, z);
    if (!best || c > best.c) best = { x, z, h, c };
  }
  if (best) spots.push({ p: new THREE.Vector3(best.x, best.h + 2.2, best.z), hint: 'di bawah kanopi yang gelap' });

  // deepest reachable point of each river gorge (flight is clamped to the inner 360 m)
  const reach = (p) => Math.max(Math.abs(p[0]), Math.abs(p[2])) < 320;
  const rin = world.riverIn.filter(reach);
  const rout = world.riverOut.filter(reach);
  spots.push({ p: V(rin[0]).add(new THREE.Vector3(0, 2.5, 0)), hint: 'di ngarai sungai barat' });
  spots.push({ p: V(rout[rout.length - 1]).add(new THREE.Vector3(0, 2.5, 0)), hint: 'di ngarai sungai timur' });

  // a mountain peak on the rim
  let peak = null;
  for (let i = 0; i < 600; i++) {
    const a = R() * Math.PI * 2;
    const r = 290 + R() * 40;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    const h = hf.get(x, z);
    if (!peak || h > peak.h) peak = { x, z, h };
  }
  spots.push({ p: new THREE.Vector3(peak.x, peak.h + 6, peak.z), hint: 'di puncak gunung' });

  const palms = veg.placed.palm || [];
  if (palms.length) {
    const pm = palms[Math.floor(R() * palms.length)];
    spots.push({ p: new THREE.Vector3(pm.x, pm.h + 5, pm.z), hint: 'di antara pohon palem' });
  }
  const logs = veg.placed.log || [];
  if (logs.length) {
    const lg = logs[Math.floor(R() * logs.length)];
    spots.push({ p: new THREE.Vector3(lg.x, lg.h + 1.6, lg.z), hint: 'di atas batang kayu tumbang' });
  }
  while (spots.length < 12) {
    const x = (R() * 2 - 1) * 280;
    const z = (R() * 2 - 1) * 280;
    spots.push({ p: new THREE.Vector3(x, Math.max(hf.get(x, z), 0) + 12, z), hint: 'di udara terbuka' });
  }
  return spots.slice(0, 12);
}

function beamMaterial(color) {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(color) }, uTime: { value: 0 }, uAlpha: { value: 0.35 } },
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `uniform vec3 uColor; uniform float uTime, uAlpha; varying vec2 vUv;
      void main(){ float a = (1.0 - vUv.y) * (0.6 + 0.4 * sin(vUv.y * 30.0 - uTime * 3.0)) * uAlpha;
        float edge = 1.0 - abs(vUv.x - 0.5) * 2.0; gl_FragColor = vec4(uColor, a * edge * edge); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  });
}

export class Adventure {
  constructor({ scene, items, world, hf, veg, fx, audio }) {
    this.scene = scene;
    this.fx = fx;
    this.audio = audio;
    this.hf = hf;
    this.world = world;
    this.group = new THREE.Group();
    scene.add(this.group);

    const featherSrc = items.getObjectByName('golden_feather');
    const nestSrc = items.getObjectByName('nest');
    featherSrc.traverse((o) => {
      if (o.isMesh) {
        o.material.emissiveIntensity = 1.4;
        o.material.envMapIntensity = 1.5;
        o.castShadow = true;
      }
    });

    this.spots = featherSpots(world, hf, veg);
    this.feathers = this.spots.map((s, i) => {
      const g = new THREE.Group();
      const f = featherSrc.clone();
      f.scale.setScalar(1.4);
      f.rotation.z = 0.3;
      g.add(f);
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 60, 12, 1, true), beamMaterial(0xffd36a));
      beam.position.y = 30;
      g.add(beam);
      g.position.copy(s.p);
      g.userData = { feather: f, beam, phase: i * 1.7, hint: s.hint, taken: false };
      this.group.add(g);
      return g;
    });

    // nest on the plateau, a short glide from the waterfall
    const st = world.stream;
    const np = V(st[1]);
    const side = V(st[2]).sub(V(st[0])).setY(0).normalize();
    np.add(new THREE.Vector3(-side.z, 0, side.x).multiplyScalar(14));
    np.y = hf.get(np.x, np.z) + 0.15;
    this.nest = nestSrc.clone();
    this.nest.scale.setScalar(1.3);
    this.nest.position.copy(np);
    this.nest.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
      }
    });
    scene.add(this.nest);
    this.nestBeam = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.2, 140, 16, 1, true), beamMaterial(0x9cf2ff));
    this.nestBeam.position.copy(np).add(new THREE.Vector3(0, 70, 0));
    this.nestBeam.visible = false;
    scene.add(this.nestBeam);
    this.time = 0;
    this.reset();
  }

  reset() {
    this.collected = 0;
    this.done = false;
    this.won = false;
    this.elapsed = 0;
    for (const f of this.feathers) {
      f.visible = true;
      f.userData.taken = false;
    }
    this.nestBeam.visible = false;
  }

  setActive(on) {
    this.active = on;
    this.group.visible = on;
    this.nestBeam.visible = on && this.done;
  }

  get total() {
    return this.feathers.length;
  }

  target(from) {
    if (!this.active || this.won) return null;
    if (this.done) return { pos: this.nest.position.clone().add(new THREE.Vector3(0, 1, 0)), label: 'Sarang' };
    let best = null;
    let bd = Infinity;
    for (const f of this.feathers) {
      if (f.userData.taken) continue;
      const d = f.position.distanceToSquared(from);
      if (d < bd) {
        bd = d;
        best = f;
      }
    }
    return best ? { pos: best.position, label: 'Bulu emas', hint: best.userData.hint } : null;
  }

  update(dt, bird, events) {
    this.time += dt;
    for (const f of this.feathers) {
      if (!f.visible) continue;
      const u = f.userData;
      u.feather.rotation.y += dt * 1.6;
      u.feather.position.y = Math.sin(this.time * 2 + u.phase) * 0.25;
      u.beam.material.uniforms.uTime.value = this.time;
      const d = f.position.distanceTo(bird.pos);
      u.beam.material.uniforms.uAlpha.value = THREE.MathUtils.clamp(d / 120, 0.05, 0.35);
      if (Math.random() < dt * 6) {
        const p = f.position.clone().add(new THREE.Vector3((Math.random() - 0.5) * 1.5, (Math.random() - 0.5) * 1.5, (Math.random() - 0.5) * 1.5));
        this.fx.sparkle.spawn(p, new THREE.Vector3(0, 0.4, 0), { life: 1.2, size: 0.25, color: [1, 0.85, 0.4], alpha: 0.9 });
      }
      if (!this.active || u.taken) continue;
      if (d < 3.4) {
        u.taken = true;
        f.visible = false;
        this.collected++;
        for (let i = 0; i < 40; i++) {
          const v = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.3, Math.random() - 0.5).normalize().multiplyScalar(3 + Math.random() * 4);
          this.fx.sparkle.spawn(f.position, v, { life: 1.4, size: 0.35, color: [1, 0.82, 0.35], alpha: 1, drag: 2 });
        }
        this.audio?.chime(this.collected);
        bird.stamina = Math.min(100, bird.stamina + 35);
        if (this.collected >= this.total) {
          this.done = true;
          this.nestBeam.visible = true;
          events.toast('Semua bulu terkumpul! Terbang ke sarang di atas air terjun');
        } else events.toast(`Bulu emas ${this.collected}/${this.total}`);
      }
    }
    if (this.active && !this.won) {
      this.elapsed += dt;
      this.nestBeam.material.uniforms.uTime.value = this.time;
      if (this.done && bird.pos.distanceTo(this.nest.position) < (bird.mode === 'ground' ? 7 : 4.5)) {
        this.won = true;
        this.audio?.chime(20);
        events.win(this.elapsed);
      }
    }
  }
}
