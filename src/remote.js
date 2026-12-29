import * as THREE from 'three';
import { BIRD_SCALE, FLAG, WEAPON_IDS } from './shared/rules.js';
import { Fader, thermalize, hawkMarker } from './powers.js';

// gun clutched at the bird's right side, in bird-local units (before BIRD_SCALE); the side shows from the shoulder camera
export const GUN_MOUNT = new THREE.Vector3(0.15, -0.1, -0.08);
const INTERP_DELAY = 110; // ms behind the newest snapshot

const lerpAngle = (a, b, t) => {
  let d = ((b - a + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
  return a + d * t;
};

// Bird model copy with its own materials, tinted with the player's colour
export function tintedBird(template, color) {
  const m = template.clone(true);
  const c = new THREE.Color(color);
  m.traverse((o) => {
    if (!o.isMesh) return;
    o.material = o.material.clone();
    o.material.colorWrite = true;
    o.material.depthWrite = true;
    o.castShadow = true;
    if (o.material.name === 'bird_body') o.material.color.copy(c);
    else if (o.material.name === 'bird_wing') o.material.color.copy(c).lerp(new THREE.Color(1, 1, 1), 0.55);
  });
  return m;
}

export function wingSet(model) {
  const w = {
    li: model.getObjectByName('wing_L_inner'),
    lo: model.getObjectByName('wing_L_outer'),
    ri: model.getObjectByName('wing_R_inner'),
    ro: model.getObjectByName('wing_R_outer'),
  };
  for (const x of Object.values(w)) x.userData.rest = x.quaternion.clone();
  return w;
}

const Q = new THREE.Quaternion();
const E = new THREE.Euler();
export function poseWings(w, phase, flap, fold) {
  const s = Math.sin(phase);
  const inner = 0.1 + flap * s * 0.8 * (1 - fold);
  const outer = flap * Math.sin(phase - 0.7) * 0.55 * (1 - fold);
  const set = (x, yaw, roll) => x.quaternion.copy(x.userData.rest).multiply(Q.setFromEuler(E.set(0, yaw, roll, 'YZX')));
  set(w.li, -fold * 0.9, inner);
  set(w.ri, fold * 0.9, -inner);
  set(w.lo, -fold * 1.2, outer);
  set(w.ro, fold * 1.2, -outer);
}

// Name tag + health bar (+ taunt bubble) drawn on a canvas sprite
class Tag {
  constructor(name, color) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 256;
    this.canvas.height = 96;
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.tex, transparent: true, depthWrite: false, fog: false }));
    this.sprite.scale.set(4.2, 1.575, 1);
    this.sprite.renderOrder = 8;
    this.name = name;
    this.color = `#${new THREE.Color(color).getHexString()}`;
    this.hp = -1;
    this.armor = -1;
    this.taunt = '';
    this.draw(100, 0);
  }

  draw(hp, armor, taunt = this.taunt) {
    if (hp === this.hp && armor === this.armor && taunt === this.taunt) return;
    this.hp = hp;
    this.armor = armor;
    this.taunt = taunt;
    const g = this.canvas.getContext('2d');
    g.clearRect(0, 0, 256, 96);
    if (taunt) {
      g.font = 'bold 19px system-ui, sans-serif';
      const w = Math.min(250, g.measureText(taunt).width + 18);
      g.fillStyle = 'rgba(255,255,255,0.92)';
      g.beginPath();
      g.roundRect(128 - w / 2, 0, w, 28, 12);
      g.fill();
      g.fillStyle = '#222';
      g.textAlign = 'center';
      g.fillText(taunt, 128, 21, 240);
    }
    g.font = 'bold 22px system-ui, sans-serif';
    g.textAlign = 'center';
    g.lineWidth = 4;
    g.strokeStyle = 'rgba(0,0,0,0.75)';
    g.strokeText(this.name, 128, 58);
    g.fillStyle = this.color;
    g.fillText(this.name, 128, 58);
    g.fillStyle = 'rgba(0,0,0,0.55)';
    g.fillRect(58, 68, 140, 12);
    g.fillStyle = hp > 30 ? '#6fdc5a' : '#ff5a3c';
    g.fillRect(60, 70, 136 * Math.max(0, hp) / 100, 8);
    if (armor > 0) {
      g.fillStyle = '#4a8bff';
      g.fillRect(60, 82, 136 * armor / 100, 5);
    }
    this.tex.needsUpdate = true;
  }
}

export class RemoteBird {
  constructor({ scene, template, arsenal, info }) {
    this.id = info.id;
    this.name = info.name;
    this.color = info.color;
    this.arsenal = arsenal;
    this.root = new THREE.Group();
    this.model = tintedBird(template, info.color);
    this.model.position.set(0, 0, 0);
    this.model.quaternion.identity();
    this.body = new THREE.Group();
    this.body.scale.setScalar(BIRD_SCALE);
    this.body.add(this.model);
    this.root.add(this.body);
    this.wings = wingSet(this.model);
    this.jet = arsenal.jetpack();
    this.body.add(this.jet);
    this.guns = {};
    this.weapon = null;
    this.setWeapon('blaster');
    this.tag = new Tag(info.name, info.color);
    this.tag.sprite.position.y = BIRD_SCALE * 1.05;
    this.root.add(this.tag.sprite);
    this.bubble = arsenal.shieldBubble();
    this.bubble.scale.setScalar(BIRD_SCALE * 1.1);
    this.root.add(this.bubble);
    this.fader = new Fader([this.model]);
    this.ghost = 1; // 1 = solid, near 0 = invisible
    this.thermal = null; // heat copies for Mata Elang, made on first use
    scene.add(this.root);
    this.scene = scene;
    this.buf = [];
    this.alive = info.alive ?? true;
    this.flapPhase = Math.random() * 6;
    this.flap = 0;
    this.fold = 0;
    this.spin = 0;
    this.tauntT = 0;
    this.kills = info.kills ?? 0;
    this.hp = 100;
    this.armor = 0;
    this.flags = 0;
    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.yaw = 0;
    this.pitch = 0;
    this.roll = 0;
    this.root.visible = false;
  }

  setWeapon(w) {
    if (this.weapon === w) return;
    if (this.weapon) this.guns[this.weapon].visible = false;
    if (!this.guns[w]) {
      const g = this.arsenal.gun(w);
      g.position.copy(GUN_MOUNT);
      this.body.add(g);
      this.guns[w] = g;
    }
    this.guns[w].visible = true;
    this.weapon = w;
  }

  get gun() {
    return this.guns[this.weapon];
  }

  push(ts, a) {
    // [id, x, y, z, yaw, pitch, roll, flags, hp, armor, weaponIdx, kills]
    this.buf.push({ t: ts, x: a[1], y: a[2], z: a[3], yaw: a[4], pitch: a[5], roll: a[6], f: a[7], hp: a[8], armor: a[9], w: a[10] });
    if (this.buf.length > 30) this.buf.shift();
    this.kills = a[11];
  }

  // Mata Elang on the local player: glow through walls with a marker overhead
  setThermal(on) {
    if (!on && !this.thermal) return;
    if (!this.thermal) {
      this.thermal = thermalize(this.model);
      this.marker = hawkMarker();
      this.marker.position.y = BIRD_SCALE * 1.75;
      this.root.add(this.marker);
    }
    if (this.marker.visible === on) return;
    for (const m of this.thermal) m.visible = on;
    this.marker.visible = on;
  }

  taunt(text) {
    this.tauntT = 2.6;
    this.tag.draw(this.hp, this.armor, text);
  }

  update(dt, serverNow) {
    const rt = serverNow - INTERP_DELAY;
    const b = this.buf;
    if (!b.length) return;
    let s0 = b[0];
    let s1 = b[0];
    for (let i = b.length - 1; i >= 0; i--) {
      if (b[i].t <= rt) {
        s0 = b[i];
        s1 = b[i + 1] ?? b[i];
        break;
      }
    }
    const span = s1.t - s0.t;
    const k = span > 0 ? Math.min(1, Math.max(0, (rt - s0.t) / span)) : 0;
    const prev = this.pos.clone();
    this.pos.set(s0.x + (s1.x - s0.x) * k, s0.y + (s1.y - s0.y) * k, s0.z + (s1.z - s0.z) * k);
    if (dt > 0) this.vel.copy(this.pos).sub(prev).divideScalar(dt);
    this.yaw = lerpAngle(s0.yaw, s1.yaw, k);
    this.pitch = s0.pitch + (s1.pitch - s0.pitch) * k;
    this.roll = s0.roll + (s1.roll - s0.roll) * k;
    const f = s1.f;
    this.flags = f;
    this.alive = !!(f & FLAG.alive);
    this.hp = s1.hp;
    this.armor = s1.armor;
    this.setWeapon(WEAPON_IDS[s1.w] ?? 'blaster');

    this.root.visible = this.alive;
    if (!this.alive) return;
    this.root.position.copy(this.pos);
    const ground = !!(f & FLAG.ground);
    this.body.quaternion.setFromEuler(E.set(ground ? 0 : this.pitch, this.yaw, ground ? 0 : this.roll, 'YXZ'));
    // wings
    const flapping = !!(f & FLAG.flap);
    this.flap += ((flapping ? 1 : 0) - this.flap) * Math.min(1, dt * 6);
    this.flapPhase += dt * 4.2 * (0.35 + 0.65 * this.flap) * Math.PI * 2;
    const boost = !!(f & FLAG.boost);
    this.fold += ((ground ? 1 : boost ? 0.7 : 0) - this.fold) * Math.min(1, dt * 5);
    poseWings(this.wings, this.flapPhase, this.flap, this.fold);
    this.arsenal.setJet(this.jet, boost ? 1 : 0, dt);
    this.bubble.visible = !!(f & FLAG.shield);
    // invisible: a faint shimmer, no gun, jet or name tag
    this.ghost += ((f & FLAG.invis ? 0.06 : 1) - this.ghost) * Math.min(1, dt * 5);
    this.fader.set(this.ghost > 0.98 ? 1 : this.ghost);
    const seen = this.ghost > 0.5;
    this.jet.visible = seen;
    this.gun.visible = seen;
    this.tag.sprite.visible = seen;
    const firing = !!(f & FLAG.firing);
    this.spin += ((firing ? 30 : 0) - this.spin) * Math.min(1, dt * 3);
    this.arsenal.updateGun(this.gun, dt, this.spin);
    if (this.tauntT > 0) {
      this.tauntT -= dt;
      if (this.tauntT <= 0) this.tag.draw(this.hp, this.armor, '');
    }
    this.tag.draw(this.hp, this.armor);
  }

  dispose() {
    this.scene.remove(this.root);
    this.tag.tex.dispose();
  }
}
