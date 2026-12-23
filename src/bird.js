import * as THREE from 'three';
import { clamp, damp, smoothstep } from './util.js';

const UP = new THREE.Vector3(0, 1, 0);
const NO_STICK = { x: 0, y: 0 };
// camera offsets in bird-local space (bird faces -Z)
const FP_OFFSET = new THREE.Vector3(0, 0.3, 0.0);
const TP_BACK = 3.4;
const TP_UP = 0.9;

export class Bird {
  constructor({ scene, model, camera, hf, world, veg, fx, audio }) {
    this.scene = scene;
    this.camera = camera;
    this.hf = hf;
    this.world = world;
    this.veg = veg;
    this.fx = fx;
    this.audio = audio;

    this.model = model;
    this.model.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
        if (o.material.name === 'bird_wing') {
          o.material.transparent = false;
          o.material.depthWrite = true;
          o.material.alphaTest = 0.5;
          o.material.side = THREE.DoubleSide;
        }
      }
    });
    scene.add(this.model);
    this.wings = {
      li: model.getObjectByName('wing_L_inner'),
      lo: model.getObjectByName('wing_L_outer'),
      ri: model.getObjectByName('wing_R_inner'),
      ro: model.getObjectByName('wing_R_outer'),
    };
    for (const w of Object.values(this.wings)) w.userData.rest = w.quaternion.clone();
    // body materials hidden in first person but still casting a shadow
    this.bodyMats = [];
    model.traverse((o) => {
      if (o.isMesh && /bird_(body|beak|eye|face)/.test(o.material.name) && !this.bodyMats.includes(o.material)) this.bodyMats.push(o.material);
    });

    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.fwd = new THREE.Vector3(0, 0, -1);
    this.quat = new THREE.Quaternion();
    this.camPos = new THREE.Vector3();
    this.push = new THREE.Vector3(); // knockback from explosions, decays quickly
    // storm weather set from outside (battle events); zero in the solo modes
    this.wind = new THREE.Vector3();
    this.turbulence = 0;
    this.turbT = Math.random() * 100;
    this.shake = 0;
    this.cameraMode = 'first';
    this.speedMul = 1;
    this.infinite = false;
    this.infiniteFuel = false;
    this.invertY = false;
    this.scopeSens = 1; // look speed multiplier while zoomed through a scope
    this.k = 1; // body scale (battle birds are bigger)
    this.tpSide = 0; // third-person shoulder offset
    this.tpLook = 2.5; // how far ahead the third-person camera looks
    this.reset();
  }

  setScale(k) {
    this.k = k;
    this.model.scale.setScalar(k);
  }

  reset() {
    const s = this.world.spawn;
    this.pos.set(s[0], s[1], s[2]);
    const wf = this.world.waterfall.top;
    this.yaw = Math.atan2(-(wf[0] - s[0]), -(wf[2] - s[2]));
    this.pitch = -0.05;
    this.roll = 0;
    this.yawRate = 0;
    this.speed = 14;
    this.vy = 0;
    this.mode = 'fly';
    this.stamina = 100;
    this.flapPhase = 0;
    this.flapAmt = 0;
    this.fold = 0;
    this.hop = 0;
    this.groundTime = 0;
    this.lastFlapCycle = 0;
    this.canopyTimer = 0;
    this.fuel = 100;
    this.boosting = false;
    this.boostIdle = 0;
    this.strafeV = 0;
    this.sideSpeed = 0;
    this.push.set(0, 0, 0);
    this.camPos.copy(this.pos);
  }

  setCameraMode(m) {
    this.cameraMode = m;
    for (const mat of this.bodyMats) {
      mat.colorWrite = m !== 'first';
      mat.depthWrite = m !== 'first';
    }
  }

  readInput(input) {
    const inv = this.invertY ? -1 : 1;
    const aim = this.zoom ? this.scopeSens : 1;
    // touch stick moves the bird relative to the view (forward, brake, sidestep); the view itself is the look drag
    const s = input.stick ?? NO_STICK;
    return {
      flap: input.down('KeyW') || s.y > 0.3,
      brake: input.down('KeyS') || s.y < -0.3,
      strafe: s.x,
      turn: input.axis(['KeyA', 'ArrowLeft'], ['KeyD', 'ArrowRight']),
      pitch: input.axis(['ArrowDown'], ['ArrowUp']) * inv,
      lift: input.down('Space'),
      dive: input.down('KeyZ'),
      nitro: input.down('ShiftLeft', 'ShiftRight'),
      descend: input.down('KeyC'),
      mdx: (input.mouse.dx + (input.gyro?.dx ?? 0)) * aim,
      mdy: (input.mouse.dy * inv + (input.gyro?.dy ?? 0)) * aim,
      mouse: input.usingMouse,
    };
  }

  update(dt, input) {
    const k = this.readInput(input);
    this.updateFuel(dt, k);
    if (this.mode === 'fly') this.updateFlight(dt, k);
    else this.updateGround(dt, k);
    this.animate(dt, k);
    this.updateCamera(dt);
  }

  // Jetpack nitro: burns fuel while Shift is held, trickles back after a short rest
  updateFuel(dt, k) {
    this.boosting = !!k.nitro && (this.infiniteFuel || this.fuel > 0.5);
    if (this.boosting) {
      if (!this.infiniteFuel) this.fuel = Math.max(0, this.fuel - 24 * dt);
      this.boostIdle = 0;
    } else {
      this.boostIdle += dt;
      if (this.boostIdle > 1.2) this.fuel = Math.min(100, this.fuel + 5 * dt);
    }
  }

  // gun kick: big guns shove the bird backwards (and a bit upwards)
  recoil(amount) {
    if (this.mode === 'fly') {
      this.speed = Math.max(0, this.speed - amount);
      this.pitch = Math.min(1.0, this.pitch + amount * 0.004);
    }
    this.shake = Math.min(1, this.shake + Math.min(0.35, amount * 0.025));
  }

  knock(v) {
    this.push.add(v);
    if (this.mode === 'ground') this.takeOff();
    this.shake = Math.min(1, this.shake + Math.min(0.8, v.length() * 0.04));
  }

  updateFlight(dt, k) {
    const hf = this.hf;
    const W = this.world.waterLevel;
    // steering
    this.yawRate = damp(this.yawRate, -k.turn * 1.55, 5, dt);
    const mouseYaw = -k.mdx * 0.0021;
    this.yaw += this.yawRate * dt + mouseYaw;
    this.pitch += k.pitch * 1.15 * dt - k.mdy * 0.0021;
    if (k.dive) this.pitch = damp(this.pitch, -0.8, 2.2, dt);
    else if (!k.mouse && k.pitch === 0) this.pitch = damp(this.pitch, 0.03, 0.7, dt);
    this.pitch = clamp(this.pitch, -1.35, 1.05);
    // sidestep (touch stick): slide sideways without turning, leaning into it
    this.strafeV = damp(this.strafeV || 0, (k.strafe || 0) * 14 * this.speedMul, 4, dt);
    const bank = clamp(this.yawRate * 0.5 + (mouseYaw / Math.max(dt, 1e-3)) * 0.3 - this.strafeV * 0.025, -0.95, 0.95);
    this.roll = damp(this.roll, bank, 4, dt);
    const shelter = this.turbulence > 0 ? this.buffet(dt) : 0;

    // effort + stamina
    const canFlap = this.infinite || this.stamina > 0.5;
    const flapping = (k.flap || k.lift) && canFlap;
    this.flapping = flapping;
    if (!this.infinite) {
      if (flapping) this.stamina -= (k.lift ? 13 : 9) * dt;
      else this.stamina += (k.dive ? 4 : 7) * dt;
      this.stamina = clamp(this.stamina, 0, 100);
    }

    // speed: gravity along the flight path, flapping thrust, dive boost, drag
    const m = this.speedMul;
    // climbing bleeds speed harder than diving gains it
    let acc = -9.8 * Math.sin(this.pitch) * (this.pitch > 0 ? 0.95 : 0.6);
    if (k.flap && canFlap) acc += 7.5 * m;
    if (k.dive) acc += 9 * m;
    if (this.boosting) acc += 26 * m;
    if (k.brake) acc -= 10;
    const drag = (0.011 / m) * this.speed * this.speed;
    this.speed = clamp(this.speed + (acc - drag) * dt, 0, (this.boosting ? 95 : 62) * m);

    // lift: below ~11 m/s the bird starts sinking unless it flaps upward
    const lift = smoothstep(2, 11, this.speed);
    let vyT = -0.7 - (1 - lift) * 6.5;
    if (k.lift && canFlap) vyT = 5.5 * Math.sqrt(m) + (1 - lift) * 2;
    if (k.descend) vyT -= 4.5;
    this.vy = damp(this.vy, vyT, 2.5, dt);

    this.fwd.set(-Math.sin(this.yaw) * Math.cos(this.pitch), Math.sin(this.pitch), -Math.cos(this.yaw) * Math.cos(this.pitch));
    this.vel.copy(this.fwd).multiplyScalar(this.speed);
    this.vel.x += Math.cos(this.yaw) * this.strafeV;
    this.vel.z -= Math.sin(this.yaw) * this.strafeV;
    this.vel.y += this.vy;
    this.vel.add(this.push);
    if (shelter > 0) this.vel.addScaledVector(this.wind, shelter);
    this.push.multiplyScalar(Math.exp(-2.5 * dt));
    this.pos.addScaledVector(this.vel, dt);

    // world bounds: steer back from the mountain rim
    const lim = hf.half - 40;
    for (const ax of ['x', 'z']) {
      if (Math.abs(this.pos[ax]) > lim) {
        this.pos[ax] = Math.sign(this.pos[ax]) * lim;
        this.boundsHit = 1;
      }
    }
    if (this.pos.y > 280) {
      this.pos.y = 280;
      this.vy = Math.min(this.vy, 0);
    }

    // terrain / water contact
    const g = hf.get(this.pos.x, this.pos.z);
    this.ground = g;
    this.overWater = g < W - 0.05;
    if (this.overWater) {
      const minY = W + 0.32 * this.k;
      if (this.pos.y < minY) {
        this.pos.y = minY;
        this.vy = Math.max(this.vy, 0);
        this.pitch = Math.max(this.pitch, -0.05);
        this.speed *= Math.exp(-0.9 * dt);
        this.skimming = true;
        if (Math.random() < dt * 30) this.splash(0.6);
      } else this.skimming = false;
    } else {
      this.skimming = false;
      const minY = g + 0.25 * this.k;
      if (this.pos.y < minY) {
        const slope = hf.slope(this.pos.x, this.pos.z);
        if (this.speed < 10 && this.pitch > -0.65 && slope < 0.85) {
          this.land();
        } else {
          this.pos.y = minY + 0.05;
          this.speed *= 0.55;
          this.pitch = Math.max(this.pitch, 0.25);
          this.vy = 2.5;
          this.bump(0.6);
        }
      }
    }

    // obstacles
    if (this.veg.collide(this.pos, 0.45 * this.k)) {
      this.speed *= 0.75;
      this.bump(0.35);
    }
    // brushing through leaves slows us and shakes loose a few
    this.inCanopy = this.veg.inCanopy(this.pos);
    if (this.inCanopy) {
      this.speed *= Math.exp(-0.5 * dt);
      this.canopyTimer -= dt;
      if (this.canopyTimer <= 0) {
        this.canopyTimer = 0.12;
        this.leaves(3);
        this.audio?.rustle(Math.min(1, this.speed / 20));
      }
    }
  }

  // Storm buffeting: layered sine "noise" nudges heading, pitch and roll, plus random hard jolts.
  // Weaker close to the ground and inside the canopy. Returns how much wind reaches the bird.
  buffet(dt) {
    const t = (this.turbT += dt);
    const exposure = (0.35 + 0.65 * smoothstep(4, 45, this.altitude)) * (this.inCanopy ? 0.35 : 1);
    const s = this.turbulence * exposure;
    const n = (a, b, c) => Math.sin(t * a + c) * 0.6 + Math.sin(t * b + c * 2.3) * 0.4;
    this.yaw += n(1.7, 4.3, 0.4) * 0.85 * s * dt;
    this.pitch += n(2.1, 5.3, 1.9) * 0.95 * s * dt;
    this.roll += n(2.9, 6.7, 3.1) * 2.2 * s * dt;
    this.vy += n(1.3, 3.7, 2.2) * 12 * s * dt;
    if (Math.random() < dt * 1.2 * s) {
      // a gust slams into the bird
      this.vy += (Math.random() - 0.4) * 16 * s;
      this.yaw += (Math.random() - 0.5) * 0.35 * s;
      this.roll += (Math.random() - 0.5) * 1.4 * s;
      this.speed *= 1 - 0.18 * s * Math.random();
      this.shake = Math.min(1, this.shake + 0.4 * s);
      this.audio?.thud(0.25 * s);
    }
    return exposure;
  }

  land() {
    this.mode = 'ground';
    this.speed = 0;
    this.vy = 0;
    this.pitch = clamp(this.pitch, -0.3, 0.3);
    this.roll = 0;
    this.groundTime = 0;
    this.onLand?.();
  }

  takeOff() {
    this.mode = 'fly';
    this.speed = 7;
    this.vy = 6.5;
    this.pitch = 0.25;
    this.flapAmt = 1;
    this.audio?.flap(1);
  }

  updateGround(dt, k) {
    const hf = this.hf;
    this.groundTime += dt;
    this.yaw += -k.turn * 2.0 * dt - k.mdx * 0.0021;
    this.pitch = clamp(this.pitch + k.pitch * 1.0 * dt - k.mdy * 0.0021, -0.9, 0.9);
    this.roll = damp(this.roll, 0, 6, dt);
    if (!this.infinite) this.stamina = Math.min(100, this.stamina + 22 * dt);
    const move = (k.flap ? 1 : 0) - (k.brake ? 0.6 : 0);
    this.walkSpeed = damp(this.walkSpeed || 0, move * 2.4, 8, dt);
    this.sideSpeed = damp(this.sideSpeed || 0, (k.strafe || 0) * 1.8, 8, dt);
    const fx = -Math.sin(this.yaw);
    const fz = -Math.cos(this.yaw);
    const nx = this.pos.x + (fx * this.walkSpeed + fz * -this.sideSpeed) * dt;
    const nz = this.pos.z + (fz * this.walkSpeed - fx * -this.sideSpeed) * dt;
    const ng = hf.get(nx, nz);
    if (ng > this.world.waterLevel + 0.05 && Math.abs(ng - hf.get(this.pos.x, this.pos.z)) < 0.6) {
      this.pos.x = nx;
      this.pos.z = nz;
    }
    this.veg.collide(this.pos, 0.3);
    const stride = Math.max(Math.abs(this.walkSpeed), Math.abs(this.sideSpeed));
    if (stride > 0.2) this.hop += dt * 9;
    const hopY = Math.abs(Math.sin(this.hop)) * 0.06 * Math.min(1, stride);
    this.ground = hf.get(this.pos.x, this.pos.z);
    this.pos.y = this.ground + 0.12 * this.k + hopY;
    this.fwd.set(fx * Math.cos(this.pitch), Math.sin(this.pitch), fz * Math.cos(this.pitch));
    this.vel.set(0, 0, 0);
    this.flapping = false;
    if (k.lift && this.groundTime > 0.25) this.takeOff();
    else if (this.boosting && this.groundTime > 0.15) {
      // rocket launch off the ground
      this.takeOff();
      this.speed = 20;
      this.vy = 9;
    }
  }

  animate(dt, k) {
    const ground = this.mode === 'ground';
    this.flapAmt = damp(this.flapAmt, this.flapping ? 1 : 0, 6, dt);
    const freq = (k.lift ? 5.2 : 4.0) * (0.35 + 0.65 * this.flapAmt);
    this.flapPhase += dt * freq * Math.PI * 2;
    const cycle = Math.floor(this.flapPhase / (Math.PI * 2));
    if (cycle !== this.lastFlapCycle) {
      this.lastFlapCycle = cycle;
      if (this.flapAmt > 0.4) this.audio?.flap(this.flapAmt);
    }
    const s = Math.sin(this.flapPhase);
    const foldT = ground ? 1 : k.dive ? 0.85 : smoothstep(30, 50, this.speed) * 0.5;
    this.fold = damp(this.fold, foldT, 5, dt);
    const glide = ground ? -0.15 : 0.1 + Math.sin(this.flapPhase * 0.15) * 0.03;
    const inner = glide + this.flapAmt * s * 0.8 * (1 - this.fold);
    const outer = this.flapAmt * Math.sin(this.flapPhase - 0.7) * 0.55 * (1 - this.fold) + (ground ? -0.2 : 0);
    const sweep = this.fold * (ground ? 1.35 : 0.9);
    const ofold = this.fold * (ground ? 2.7 : 1.2);
    const set = (w, yaw, roll) => {
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, roll, 'YZX'));
      w.quaternion.copy(w.userData.rest).multiply(q);
    };
    set(this.wings.li, -sweep, inner);
    set(this.wings.ri, sweep, -inner);
    set(this.wings.lo, -ofold, outer);
    set(this.wings.ro, ofold, -outer);

    const bob = ground ? 0 : -s * 0.04 * this.flapAmt;
    this.quat.setFromEuler(new THREE.Euler(this.pitch, this.yaw, this.roll, 'YXZ'));
    this.model.position.copy(this.pos);
    this.model.position.y += bob;
    // on the ground the body stays level, the head (camera) does the looking
    if (ground) this.model.quaternion.setFromEuler(new THREE.Euler(0, this.yaw, 0, 'YXZ'));
    else this.model.quaternion.copy(this.quat);
    this.bob = bob;
  }

  updateCamera(dt) {
    const cam = this.camera;
    this.shake = Math.max(0, this.shake - dt * 2.5);
    const sh = this.shake * this.shake;
    const fovT = 72 + smoothstep(12, 45, this.speed) * 16 + (this.boosting ? 8 : 0) - (this.zoom ? 40 : 0);
    cam.fov = damp(cam.fov, fovT, this.zoom ? 10 : 3, dt);
    cam.updateProjectionMatrix();
    const k = this.k;
    if (this.cameraMode === 'first') {
      const off = FP_OFFSET.clone().multiplyScalar(k).applyQuaternion(this.quat);
      cam.position.copy(this.pos).add(off);
      cam.position.y += (this.bob || 0) * 0.6;
      cam.quaternion.copy(this.quat);
      this.camPos.copy(cam.position);
    } else {
      const flat = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
      const right = new THREE.Vector3(-flat.z, 0, flat.x);
      const back = TP_BACK * k;
      const desired = this.pos.clone().addScaledVector(flat, -back * Math.cos(this.pitch * 0.6))
        .addScaledVector(UP, TP_UP * k - Math.sin(this.pitch * 0.6) * back * 0.8)
        .addScaledVector(right, this.tpSide);
      const gy = Math.max(this.hf.get(desired.x, desired.z), this.world.waterLevel) + 0.4;
      desired.y = Math.max(desired.y, gy);
      // stiffer follow when fast so the bird doesn't run away from the camera
      const follow = 7 + Math.min(10, this.speed * 0.12);
      this.camPos.x = damp(this.camPos.x, desired.x, follow, dt);
      this.camPos.y = damp(this.camPos.y, desired.y, follow, dt);
      this.camPos.z = damp(this.camPos.z, desired.z, follow, dt);
      cam.position.copy(this.camPos);
      const look = this.pos.clone().addScaledVector(this.fwd, this.tpLook * k).addScaledVector(UP, 0.3 * k)
        .addScaledVector(right, this.tpSide);
      cam.up.copy(UP);
      cam.lookAt(look);
      cam.rotateZ(this.roll * 0.35);
    }
    if (sh > 0) {
      cam.position.x += (Math.random() - 0.5) * sh * 0.3;
      cam.position.y += (Math.random() - 0.5) * sh * 0.3;
    }
  }

  bump(strength) {
    this.shake = Math.min(1, this.shake + strength);
    this.audio?.thud(strength);
    this.leaves(4);
  }

  splash(n) {
    const p = this.pos.clone();
    p.y = this.world.waterLevel + 0.05;
    for (let i = 0; i < 3; i++) {
      const v = new THREE.Vector3((Math.random() - 0.5) * 2, 2 + Math.random() * 2.5, (Math.random() - 0.5) * 2).addScaledVector(this.vel, 0.15);
      this.fx.splash.spawn(p, v, { life: 0.7, size: 0.25 + Math.random() * 0.25, color: [0.85, 0.92, 0.95], alpha: 0.75, gravity: 9, drag: 0.5 });
    }
    if (Math.random() < 0.2) this.audio?.splash(n);
  }

  leaves(n) {
    for (let i = 0; i < n; i++) {
      const p = this.pos.clone().add(new THREE.Vector3((Math.random() - 0.5) * 1.5, (Math.random() - 0.2) * 1.2, (Math.random() - 0.5) * 1.5));
      const v = new THREE.Vector3((Math.random() - 0.5) * 2, -0.5 - Math.random(), (Math.random() - 0.5) * 2).addScaledVector(this.vel, 0.25);
      const g = 0.25 + Math.random() * 0.2;
      this.fx.leaves.spawn(p, v, { life: 3, size: 0.18 + Math.random() * 0.1, color: [g * 0.7, g * 1.4, g * 0.4], alpha: 1, gravity: 1.2, drag: 1.5, sway: 3 });
    }
  }

  get altitude() {
    return this.pos.y - Math.max(this.ground ?? 0, this.world.waterLevel);
  }
}
