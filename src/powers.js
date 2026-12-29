import * as THREE from 'three';
import { POWERS, POWER_IDS, SKILLS, LOOT } from './shared/rules.js';
import { ParticlePool } from './particles.js';
import { iconSvg, iconImage } from './icons.js';

const $ = (id) => document.getElementById(id);
const hex = (c) => `#${c.toString(16).padStart(6, '0')}`;
const rand = (a, b) => a + Math.random() * (b - a);
const V = new THREE.Vector3();

// ------------------------------------------------------------------ fading a model in and out
/**
 * Makes every regular material under `roots` see-through at once. Shader materials (flames,
 * thermal) are left alone. `set(1)` puts back exactly what the materials had.
 */
export class Fader {
  constructor(roots) {
    const seen = new Map();
    this.meshes = [];
    for (const root of roots) {
      root.traverse((o) => {
        if (!o.isMesh || o.material.isShaderMaterial) return;
        this.meshes.push({ o, shadow: o.castShadow });
        const m = o.material;
        if (!seen.has(m)) seen.set(m, { m, opacity: m.opacity, transparent: m.transparent, alphaTest: m.alphaTest, depthWrite: m.depthWrite });
      });
    }
    this.mats = [...seen.values()];
    this.alpha = 1;
  }

  set(a) {
    a = Math.round(Math.min(1, a) * 100) / 100;
    if (a === this.alpha) return;
    const wasSolid = this.alpha >= 1;
    this.alpha = a;
    const solid = a >= 1;
    for (const s of this.mats) {
      const m = s.m;
      m.opacity = s.opacity * a;
      // cut-out feathers keep their shape: the alpha test scales with the fade
      m.alphaTest = s.alphaTest * a;
      m.depthWrite = solid ? s.depthWrite : s.depthWrite && a > 0.3;
      if (solid !== wasSolid) {
        m.transparent = solid ? s.transparent : true;
        m.needsUpdate = true;
      }
    }
    for (const { o, shadow } of this.meshes) o.castShadow = shadow && a > 0.35;
  }
}

// ------------------------------------------------------------------ Mata Elang: thermal silhouettes + markers
const thermalTime = { value: 0 };
const THERMAL_VERT = /* glsl */ `
  varying vec3 vN;
  varying vec3 vV;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vN = normalize(normalMatrix * normal);
    vV = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }`;
const THERMAL_FRAG = /* glsl */ `
  uniform float uTime;
  uniform sampler2D tMap;
  uniform float uCut;
  varying vec3 vN;
  varying vec3 vV;
  varying vec2 vUv;
  // cold purple -> red -> orange -> hot white, like a heat camera
  vec3 heat(float t) {
    vec3 c = mix(vec3(0.3, 0.0, 0.5), vec3(0.95, 0.05, 0.1), smoothstep(0.0, 0.35, t));
    c = mix(c, vec3(1.0, 0.55, 0.0), smoothstep(0.35, 0.65, t));
    return mix(c, vec3(1.0, 0.97, 0.6), smoothstep(0.65, 0.95, t));
  }
  void main() {
    if (uCut > 0.5 && texture2D(tMap, vUv).a < 0.5) discard;
    float f = abs(dot(normalize(vN), normalize(vV)));
    float t = clamp(f * 0.85 + 0.12 + 0.05 * sin(uTime * 7.0 + gl_FragCoord.y * 0.2), 0.0, 1.0);
    gl_FragColor = vec4(heat(t) * 1.25, 0.88);
  }`;
const thermalMats = new Map();
function thermalMat(src) {
  const cut = src.alphaTest > 0 && src.map ? src.map : null;
  if (!thermalMats.has(cut)) {
    thermalMats.set(cut, new THREE.ShaderMaterial({
      uniforms: { uTime: thermalTime, tMap: { value: cut }, uCut: { value: cut ? 1 : 0 } },
      vertexShader: THERMAL_VERT, fragmentShader: THERMAL_FRAG,
      transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide, fog: false,
    }));
  }
  return thermalMats.get(cut);
}

// heat copies of every mesh, drawn through terrain and trees; they follow the wings since they are children
export function thermalize(model) {
  const list = [];
  model.traverse((o) => {
    if (o.isMesh && !o.userData.thermal) list.push(o);
  });
  return list.map((o) => {
    const t = new THREE.Mesh(o.geometry, thermalMat(o.material));
    t.userData.thermal = true;
    t.renderOrder = 9;
    t.castShadow = false;
    t.visible = false;
    o.add(t);
    return t;
  });
}

let markerMat = null;
export function hawkMarker() {
  if (!markerMat) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    g.shadowColor = 'rgba(255, 90, 20, 0.9)';
    g.shadowBlur = 10;
    g.fillStyle = '#ff5a1f';
    g.strokeStyle = '#fff3c4';
    g.lineWidth = 4;
    g.beginPath();
    g.moveTo(12, 14);
    g.lineTo(52, 14);
    g.lineTo(32, 50);
    g.closePath();
    g.fill();
    g.stroke();
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    markerMat = new THREE.SpriteMaterial({ map: tex, depthTest: false, depthWrite: false, sizeAttenuation: false, transparent: true, fog: false });
  }
  const s = new THREE.Sprite(markerMat);
  s.scale.set(0.045, 0.045, 1);
  s.renderOrder = 10;
  s.visible = false;
  return s;
}

// ------------------------------------------------------------------ orbs on the map
const BEAM_VERT = /* glsl */ `
  varying float vY;
  void main() { vY = uv.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const BEAM_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uTime;
  varying float vY;
  void main() {
    float a = pow(1.0 - vY, 1.4) * (0.34 + 0.12 * sin(uTime * 3.0 - vY * 40.0));
    gl_FragColor = vec4(uColor * 1.5, a);
  }`;
const BEAM_H = 90;

function glowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.35, 'rgba(255,255,255,0.45)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

// coloured badge with the skill's icon, the same one as on its button
function badgeTexture(id) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const g = c.getContext('2d');
  g.fillStyle = hex(POWERS[id].color);
  g.strokeStyle = '#fff';
  g.lineWidth = 7;
  g.beginPath();
  g.arc(64, 64, 56, 0, Math.PI * 2);
  g.fill();
  g.stroke();
  const ink = id === 'smoke' ? '#33404a' : '#fff';
  iconImage(id, ink, 72).then((img) => {
    g.drawImage(img, 28, 28, 72, 72);
    tex.needsUpdate = true;
  }).catch(() => {});
  return tex;
}

// ------------------------------------------------------------------ the poop bomb
function poopModel(mat) {
  const g = new THREE.Group();
  for (const [r, y] of [[0.55, 0], [0.42, 0.42], [0.27, 0.78]]) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(r, 12, 8), mat);
    m.scale.y = 0.75;
    m.position.y = y;
    g.add(m);
  }
  g.scale.setScalar(1.5);
  return g;
}

// a random splat shape: a lumpy ring of points joined with curves
function blobPath(spikes) {
  const n = 22;
  const pts = [];
  const wobble = rand(0, 6);
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    // an uneven rim plus the odd splash sticking out
    const r = spikes && Math.random() < 0.28 ? rand(42, 49) : 30 + 5 * Math.sin(a * 2 + wobble) + rand(-2.5, 2.5);
    pts.push([50 + Math.cos(a) * r, 50 + Math.sin(a) * r]);
  }
  const mid = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  let d = `M${mid(pts[n - 1], pts[0]).map((v) => v.toFixed(1)).join(' ')}`;
  for (let i = 0; i < n; i++) {
    const m = mid(pts[i], pts[(i + 1) % n]);
    d += `Q${pts[i][0].toFixed(1)} ${pts[i][1].toFixed(1)} ${m[0].toFixed(1)} ${m[1].toFixed(1)}`;
  }
  return `${d}Z`;
}

/**
 * Everything the four power skills draw: orbs with beams, the smoke screen, poop bombs,
 * the poop splat over the screen, Mata Elang's thermal view and the local bird's invisibility.
 */
export class PowerFx {
  constructor(battle) {
    this.b = battle;
    this.scene = battle.scene;
    this.cloud = new ParticlePool(this.scene, 900);
    this.poopMat = new THREE.MeshStandardMaterial({ color: 0x6b4423, roughness: 0.55 });
    this.orbs = new Map();
    this.poops = new Map();
    this.emitters = [];
    this.clouds = [];
    this.time = 0;

    const glow = glowTexture();
    this.beamGeo = new THREE.CylinderGeometry(0.3, 0.3, 1, 10, 1, true).translate(0, 0.5, 0);
    this.coreGeo = new THREE.IcosahedronGeometry(0.75, 1);
    this.ringGeo = new THREE.TorusGeometry(1.45, 0.07, 6, 40);
    this.kinds = {};
    for (const id of POWER_IDS) {
      const color = new THREE.Color(POWERS[id].color);
      this.kinds[id] = {
        beam: new THREE.ShaderMaterial({
          uniforms: { uColor: { value: color }, uTime: { value: 0 } }, vertexShader: BEAM_VERT, fragmentShader: BEAM_FRAG,
          transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
        }),
        core: new THREE.MeshBasicMaterial({ color, fog: false }),
        ring: new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, fog: false }),
        glow: new THREE.SpriteMaterial({ map: glow, color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }),
        badge: new THREE.SpriteMaterial({ map: badgeTexture(id), transparent: true, depthWrite: false, fog: false }),
      };
    }

    // screen overlays
    const hud = $('br-hud');
    const add = (id) => {
      const el = document.createElement('div');
      el.id = id;
      hud.insertBefore(el, hud.firstChild);
      return el;
    };
    this.dom = { smoke: add('br-smokeview'), splat: add('br-splat'), hawk: add('br-hawk'), buffs: add('br-buffs') };
    this.reset();
  }

  reset() {
    for (const o of this.orbs.values()) this.scene.remove(o.g);
    this.orbs.clear();
    for (const p of this.poops.values()) this.scene.remove(p.mesh);
    this.poops.clear();
    this.emitters = [];
    this.clouds = [];
    this.invisT = 0;
    this.hawkT = 0;
    this.splatT = 0;
    this.smokeView = 0;
    this.dom.splat.innerHTML = '';
    this.dom.splat.style.opacity = 0;
    this.dom.hawk.classList.remove('on');
    this.dom.smoke.style.opacity = 0;
    this.dom.buffs.innerHTML = this.lastBuffs = '';
  }

  // the local bird died: its own effects stop
  onDeath() {
    this.invisT = 0;
    this.hawkT = 0;
    this.splatT = Math.min(this.splatT, 0.5);
  }

  // ---------------------------------------------------------------- server messages
  onPower(m) {
    const b = this.b;
    const me = m.id === b.me;
    const pos = b.posOf(m.id);
    const [vol, pan] = pos ? b.spatial(pos) : [0, 0];
    this.sfx(m.s, me ? 1 : vol, me ? 0 : pan);
    if (m.s === 'invis') {
      if (me) this.invisT = m.dur;
      // a purple puff where the bird vanishes
      if (pos) {
        for (let i = 0; i < 30; i++) {
          const v = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.3, Math.random() - 0.5).normalize().multiplyScalar(rand(2, 6));
          b.fx.sparkle.spawn(pos, v, { life: 0.8, size: 0.7, color: [0.75, 0.45, 1], alpha: 1 });
        }
      }
    } else if (m.s === 'smoke') {
      this.emitters.push({ id: m.id, t: m.dur, acc: 0, mark: 0 });
    } else if (m.s === 'hawk' && me) {
      this.hawkT = m.dur;
    }
  }

  onPoop(m) {
    const mesh = poopModel(this.poopMat);
    this.scene.add(mesh);
    this.poops.set(m.id, { mesh, p: new THREE.Vector3(...m.o), v: new THREE.Vector3(...m.v), spin: 0 });
    if (m.by !== this.b.me) this.sfx('poop', ...this.b.spatial(new THREE.Vector3(...m.o)));
  }

  onPlop(m) {
    const b = this.b;
    const e = this.poops.get(m.id);
    if (e) this.scene.remove(e.mesh);
    this.poops.delete(m.id);
    const p = new THREE.Vector3(...m.p);
    this.splatter(p, 40);
    for (const id of m.hit) {
      const pos = b.posOf(id);
      if (pos && id !== b.me) this.splatter(pos, 14);
    }
    this.sfx('splat', ...b.spatial(p, 200));
    if (m.by === b.me && m.hit.length) b.flashCenter(m.hit.length > 1 ? `KENA! ${m.hit.length} burung kebelet tak bisa melihat` : 'KENA! Pandangannya tertutup berak', 2);
  }

  onSplat(m) {
    this.splatT = m.dur;
    this.splatDur = m.dur;
    this.drawSplat();
    this.sfx('splat', 1, 0);
    this.b.bird.shake = Math.min(1, this.b.bird.shake + 0.3);
    this.b.hud.toast('Kamu kena berak! Pandanganmu terganggu', 2);
  }

  splatter(p, n) {
    const b = this.b;
    for (let i = 0; i < n; i++) {
      const v = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.9, Math.random() - 0.5).normalize().multiplyScalar(rand(4, 11));
      const white = Math.random() < 0.3;
      b.feathers.spawn(p, v, { life: 1.6, size: rand(0.4, 0.8), color: white ? [0.92, 0.9, 0.82] : [0.42, 0.27, 0.12], alpha: 1, gravity: 12, drag: 0.6 });
    }
  }

  // big wet blobs over the screen (brown ones and white bird-style ones), with gaps so the player is not completely blind
  drawSplat() {
    const blobs = [];
    const uid = (this.splatN = (this.splatN ?? 0) + 1);
    for (let i = 0; i < 7; i++) {
      const size = rand(24, 44);
      const x = rand(-5, 95 - size * 0.6);
      const y = rand(-5, 90 - size * 0.6);
      const drip = rand(4, 12).toFixed(1);
      const white = i % 3 === 1;
      const [c0, c1, c2] = white ? ['#fbf8ee', '#e6dfc9', '#b9ae90'] : ['#8a6236', '#5c3b1b', '#3a2410'];
      const g = `pg${uid}-${i}`;
      // white droppings get a dark centre, brown ones a lighter swirl
      const core = white ? `<path d="${blobPath(false)}" fill="#4a3018" transform="translate(32 34) scale(0.36)"/>`
        : `<path d="${blobPath(false)}" fill="#6f4a24" opacity="0.7" transform="translate(28 26) scale(0.42)"/>`;
      blobs.push(`<svg viewBox="0 0 100 100" style="left:${x}vw;top:${y}vh;width:${size}vmax;height:${size}vmax;--drip:${drip}vh;animation-duration:${this.splatDur}s">
        <defs><radialGradient id="${g}" cx="42%" cy="38%" r="65%"><stop offset="0" stop-color="${c0}"/><stop offset="0.6" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></radialGradient></defs>
        <path d="${blobPath(true)}" fill="url(#${g})"/>${core}
        <ellipse cx="38" cy="33" rx="10" ry="4.5" fill="#fff" opacity="0.38" transform="rotate(-28 38 33)"/></svg>`);
    }
    for (let i = 0; i < 16; i++) {
      const s = rand(1.2, 4);
      blobs.push(`<i style="left:${rand(0, 98)}vw;top:${rand(0, 96)}vh;width:${s}vmax;height:${s}vmax"></i>`);
    }
    this.dom.splat.innerHTML = blobs.join('');
  }

  // ---------------------------------------------------------------- per frame
  update(dt) {
    const b = this.b;
    this.time += dt;
    thermalTime.value = this.time;
    this.invisT = Math.max(0, this.invisT - dt);
    this.hawkT = Math.max(0, this.hawkT - dt);
    this.splatT = Math.max(0, this.splatT - dt);
    this.updateOrbs(dt);
    this.updateSmoke(dt);
    this.updatePoops(dt);

    // Mata Elang: every other bird glows through walls with a marker on top
    const hawk = this.hawkT > 0 && b.alive;
    for (const r of b.remotes.values()) r.setThermal(hawk && r.alive);
    this.dom.hawk.classList.toggle('on', hawk);
    this.dom.splat.style.opacity = Math.min(1, this.splatT / 2).toFixed(2);
    if (this.splatT <= 0 && this.dom.splat.innerHTML) this.dom.splat.innerHTML = '';
    this.dom.smoke.style.opacity = this.smokeView.toFixed(2);
    this.updateBuffs();
  }

  updateOrbs(dt) {
    const b = this.b;
    const cam = b.camera.position;
    const seen = new Set();
    for (const it of b.lootField.items.values()) {
      if (!LOOT[it.type]?.power) continue;
      seen.add(it.id);
      if (!this.orbs.has(it.id)) this.orbs.set(it.id, this.makeOrb(it));
    }
    for (const [id, o] of this.orbs) {
      if (seen.has(id)) continue;
      this.scene.remove(o.g);
      this.orbs.delete(id);
    }
    for (const k of Object.values(this.kinds)) {
      k.beam.uniforms.uTime.value = this.time;
      k.glow.opacity = 0.65 + 0.25 * Math.sin(this.time * 4);
    }
    for (const o of this.orbs.values()) {
      const t = this.time + o.ph;
      o.body.position.y = o.lift + Math.sin(t * 2) * 0.3;
      o.core.rotation.set(t * 0.7, t * 1.1, 0);
      o.ring.rotation.set(Math.PI / 2 + Math.sin(t) * 0.4, t * 1.5, 0);
      // the beam gets wider with distance so it still shows as a thin line far away
      const d = V.copy(o.pos).sub(cam).length();
      const w = Math.max(1, d / 40);
      o.beam.scale.set(w, BEAM_H, w);
    }
  }

  makeOrb(it) {
    const k = this.kinds[it.type];
    const b = this.b;
    const g = new THREE.Group();
    const ground = Math.max(b.hf.get(it.pos.x, it.pos.z), b.world.waterLevel);
    g.position.set(it.pos.x, ground, it.pos.z);
    const beam = new THREE.Mesh(this.beamGeo, k.beam);
    beam.renderOrder = 4;
    beam.frustumCulled = false;
    const body = new THREE.Group();
    const core = new THREE.Mesh(this.coreGeo, k.core);
    const ring = new THREE.Mesh(this.ringGeo, k.ring);
    const glow = new THREE.Sprite(k.glow);
    glow.scale.setScalar(5.5);
    const badge = new THREE.Sprite(k.badge);
    badge.scale.setScalar(2.3);
    badge.position.y = 2.7;
    badge.renderOrder = 6; // drawn over the beam that runs through the orb
    body.add(core, ring, glow, badge);
    g.add(beam, body);
    this.scene.add(g);
    return { g, body, core, ring, beam, pos: it.pos, lift: it.pos.y - ground, ph: Math.random() * 6 };
  }

  // Kabut Asap: a thick white trail behind the bird; flying into it whites out the screen
  updateSmoke(dt) {
    const b = this.b;
    const def = POWERS.smoke;
    this.emitters = this.emitters.filter((e) => {
      e.t -= dt;
      const pos = b.posOf(e.id);
      if (e.t <= 0 || !pos || (e.id === b.me && !b.alive)) return false;
      e.acc += dt * 34;
      for (; e.acc >= 1; e.acc -= 1) {
        const v = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.6 - 0.1, Math.random() - 0.5).multiplyScalar(5);
        this.cloud.spawn(pos.clone().add(V.set(rand(-1.5, 1.5), rand(-1, 1), rand(-1.5, 1.5))), v,
          { life: def.life * rand(0.8, 1), size: rand(9, 14), color: [0.94, 0.95, 0.97], alpha: 0.85, drag: 0.7 });
      }
      // a blinding volume every few metres along the trail
      e.mark -= dt;
      if (e.mark <= 0) {
        e.mark = 0.2;
        this.clouds.push({ p: pos.clone(), by: e.id, age: 0 });
      }
      return true;
    });
    // puffs right at the camera would be huge clamped squares; the white-out overlay covers that case
    const cam = b.camera.position;
    for (const it of this.cloud.items) it.alpha = 0.85 * THREE.MathUtils.smoothstep(it.p.distanceTo(cam), 3, 10);
    this.cloud.update(dt);
    let dense = 0;
    this.clouds = this.clouds.filter((c) => {
      c.age += dt;
      if (c.age > def.life) return false;
      if (c.by === b.me) return true;
      const r = def.cloud * Math.min(1, 0.4 + c.age / 2);
      const fade = Math.min(1, (def.life - c.age) / 3);
      const k = 1 - c.p.distanceTo(cam) / r;
      if (k > 0) dense = Math.max(dense, Math.min(1, k * 2.2) * fade);
      return true;
    });
    this.smokeView += (dense * 0.94 - this.smokeView) * Math.min(1, dt * 6);
    // a bird inside the smoke loses its name tag, so the tag cannot give it away
    if (!this.clouds.length) return;
    for (const r of b.remotes.values()) {
      if (!r.alive) continue;
      for (const c of this.clouds) {
        if (c.p.distanceToSquared(r.pos) < (def.cloud * 0.8) ** 2) {
          r.tag.sprite.visible = false;
          break;
        }
      }
    }
  }

  updatePoops(dt) {
    const b = this.b;
    const g = POWERS.poop.gravity;
    for (const e of this.poops.values()) {
      e.v.y -= g * dt;
      e.p.addScaledVector(e.v, dt);
      const floor = Math.max(b.hf.get(e.p.x, e.p.z), b.world.waterLevel) + 0.3;
      if (e.p.y < floor) {
        e.p.y = floor;
        e.v.set(0, 0, 0);
      }
      e.spin += dt * 8;
      e.mesh.position.copy(e.p);
      e.mesh.rotation.set(Math.sin(e.spin) * 0.6, e.spin, 0);
      if (Math.random() < 0.35) b.smoke.spawn(e.p, new THREE.Vector3(0, 0.8, 0), { life: 0.6, size: 0.7, color: [0.45, 0.32, 0.15], alpha: 0.5, drag: 1 });
    }
  }

  // small chips under the event line: what is running on the local bird and for how long
  updateBuffs() {
    const b = this.b;
    const mine = this.emitters.find((e) => e.id === b.me);
    const list = [
      ['invis', this.invisT], ['hawk', this.hawkT], ['smoke', mine?.t ?? 0],
    ].filter(([, t]) => t > 0).map(([id, t]) => `<span style="--c:${hex(POWERS[id].color)}">${iconSvg(id)}${POWERS[id].name} ${t.toFixed(1)}</span>`);
    if (this.splatT > 0) list.push(`<span class="bad" style="--c:${hex(POWERS.poop.color)}">${iconSvg('poop')}Kena berak ${this.splatT.toFixed(1)}</span>`);
    const html = list.join('');
    if (html !== this.lastBuffs) this.dom.buffs.innerHTML = this.lastBuffs = html;
  }

  active(id) {
    if (id === 'invis') return this.invisT > 0;
    if (id === 'hawk') return this.hawkT > 0;
    if (id === 'smoke') return this.emitters.some((e) => e.id === this.b.me);
    return false;
  }

  // the local bird while invisible: a bit see-through, blinking slowly
  selfAlpha() {
    if (this.invisT <= 0) return 1;
    return 0.52 + 0.16 * Math.sin(this.time * Math.PI * 1.4);
  }

  // ---------------------------------------------------------------- minimap
  drawMap(g, toMap) {
    const b = this.b;
    for (const it of b.lootField.items.values()) {
      if (!LOOT[it.type]?.power) continue;
      const [x, y] = toMap(it.pos);
      g.fillStyle = hex(POWERS[it.type].color);
      g.strokeStyle = 'rgba(0, 0, 0, 0.7)';
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(x, y - 4.5);
      g.lineTo(x + 4.5, y);
      g.lineTo(x, y + 4.5);
      g.lineTo(x - 4.5, y);
      g.closePath();
      g.fill();
      g.stroke();
    }
    if (this.hawkT > 0 && b.alive) {
      const pulse = 0.5 + 0.5 * Math.sin(this.time * 8);
      for (const r of b.remotes.values()) {
        if (!r.alive) continue;
        const [x, y] = toMap(r.pos);
        g.fillStyle = '#ff5a1f';
        g.beginPath();
        g.arc(x, y, 3.5, 0, Math.PI * 2);
        g.fill();
        g.strokeStyle = `rgba(255, 176, 32, ${0.4 + 0.6 * pulse})`;
        g.lineWidth = 1.5;
        g.beginPath();
        g.arc(x, y, 6 + pulse * 2, 0, Math.PI * 2);
        g.stroke();
      }
    }
  }

  // ---------------------------------------------------------------- sounds
  sfx(kind, vol = 1, pan = 0) {
    const a = this.b.audio;
    if (!a.ctx || vol <= 0.01) return;
    if (kind === 'invis') {
      a.tone([900, 260], { dur: 0.55, vol: 0.07 * vol, pan });
      a.tone([1350, 420], { dur: 0.5, vol: 0.04 * vol, type: 'triangle', pan, at: 0.06 });
    } else if (kind === 'smoke') {
      a.burst({ freq: 900, q: 0.6, dur: 1.1, vol: 0.3 * vol, pan });
    } else if (kind === 'hawk') {
      a.tone([1700, 2500, 1400], { dur: 0.6, vol: 0.05 * vol, type: 'sawtooth', pan });
    } else if (kind === 'poop') {
      a.tone([200, 90], { dur: 0.22, vol: 0.12 * vol, type: 'square', pan });
    } else if (kind === 'splat') {
      a.burst({ freq: 480, q: 0.7, dur: 0.3, vol: 0.45 * vol, pan });
      a.tone([150, 55], { dur: 0.28, vol: 0.12 * vol, pan });
    }
  }
}

// ------------------------------------------------------------------ skill slots (desktop bar + touch buttons)
const SLOTS = [
  ...['egg', 'shield', 'heal'].map((id) => ({ id, key: SKILLS[id].key.slice(-1), name: SKILLS[id].name })),
  ...POWER_IDS.map((id) => ({ id, key: POWERS[id].key.slice(-1), name: POWERS[id].name, power: true })),
];

export class SkillBar {
  constructor() {
    const bar = $('br-skills');
    bar.innerHTML = SLOTS.map((s) => `<span class="slot${s.power ? ' power' : ''}" data-s="${s.id}" title="${s.name}"${s.power ? ` style="--c:${hex(POWERS[s.id].color)}"` : ''}>${iconSvg(s.id)}<kbd>${s.key}</kbd></span>`).join('');
    this.slots = SLOTS.map((s) => ({
      ...s,
      els: [bar.querySelector(`[data-s="${s.id}"]`), $(`t-${s.id}`)].filter(Boolean),
      total: (POWERS[s.id] ?? SKILLS[s.id]).cooldown,
      kbd: bar.querySelector(`[data-s="${s.id}"] kbd`),
      n: -1, cd: -1, on: null, sel: null,
    }));
  }

  // sel = power on Q; cooldownLeft(id) in seconds, active(id) = effect running
  update(inv, sel, cooldownLeft, active) {
    for (const s of this.slots) {
      if (s.power && (s.id === sel) !== s.sel) {
        s.sel = s.id === sel;
        s.els[0].classList.toggle('sel', s.sel);
        s.kbd.textContent = s.sel ? 'Q' : s.key;
      }
      const n = inv[s.id] ?? 0;
      if (n !== s.n) {
        s.n = n;
        for (const el of s.els) el.dataset.n = n;
      }
      const left = cooldownLeft(s.id);
      const cd = left > 0 ? Math.ceil(left * 10) : 0;
      if (cd !== s.cd) {
        s.cd = cd;
        for (const el of s.els) {
          if (cd > 0 && s.total >= 2) {
            el.dataset.cd = Math.ceil(left);
            el.style.setProperty('--cd', (left / s.total).toFixed(3));
          } else {
            delete el.dataset.cd;
          }
        }
      }
      const on = active(s.id);
      if (on !== s.on) {
        s.on = on;
        for (const el of s.els) el.classList.toggle('on', on);
      }
    }
  }
}
