import * as THREE from 'three';

const RAIN = 2400;
const BOX = 45; // rain fills a box of +-BOX metres around the camera
const BOX_Y = 30;
const FALL = 34;
const TMP = new THREE.Vector3();
const DIR = new THREE.Vector3();
const Q = new THREE.Quaternion();
const M = new THREE.Matrix4();
const S = new THREE.Vector3();
const Z = new THREE.Vector3(0, 0, 1);

/**
 * Heavy-weather visuals for the storm event: rain streaks around the camera,
 * glowing warning columns where lightning is about to land, and the bolts themselves.
 */
export class Weather {
  constructor(scene, hf, world) {
    this.scene = scene;
    this.level = 0;
    this.wave = new TsunamiWave(scene, hf, world);

    // rain: line segments that wrap around the camera
    this.drops = new Float32Array(RAIN * 3);
    for (let i = 0; i < RAIN; i++) {
      this.drops[i * 3] = (Math.random() * 2 - 1) * BOX;
      this.drops[i * 3 + 1] = (Math.random() * 2 - 1) * BOX_Y;
      this.drops[i * 3 + 2] = (Math.random() * 2 - 1) * BOX;
    }
    this.rainPos = new Float32Array(RAIN * 6);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.rainPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.rainMat = new THREE.LineBasicMaterial({ color: 0xaabbd0, transparent: true, opacity: 0, depthWrite: false, fog: false });
    this.rain = new THREE.LineSegments(geo, this.rainMat);
    this.rain.frustumCulled = false;
    this.rain.renderOrder = 4;
    this.rain.visible = false;
    scene.add(this.rain);
    this.rainOrigin = null;

    // warning columns: translucent cylinder showing the strike radius + a ground ring
    this.warnGeo = new THREE.CylinderGeometry(1, 1, 1, 40, 1, true).translate(0, 0.5, 0);
    this.ringGeo = new THREE.RingGeometry(0.85, 1, 48).rotateX(-Math.PI / 2);
    this.warnings = new Map();

    // bolts: jagged chains of thin boxes in one instanced mesh
    const boltGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0, 0.5);
    const boltMat = new THREE.MeshBasicMaterial({ color: 0xe4ecff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    this.boltMesh = new THREE.InstancedMesh(boltGeo, boltMat, 400);
    this.boltMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(400 * 3), 3);
    this.boltMesh.frustumCulled = false;
    this.boltMesh.renderOrder = 7;
    this.boltMesh.count = 0;
    scene.add(this.boltMesh);
    this.bolts = [];
    this.col = new THREE.Color();
  }

  // a column marks where lightning will land in `delay` seconds
  warn(id, p, radius, delay) {
    const mat = new THREE.MeshBasicMaterial({ color: 0x6fa8ff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
    const col = new THREE.Mesh(this.warnGeo, mat);
    col.position.set(p.x, p.y - 4, p.z);
    col.scale.set(radius, 320, radius);
    col.renderOrder = 5;
    const ringMat = mat.clone();
    const ring = new THREE.Mesh(this.ringGeo, ringMat);
    ring.position.set(p.x, p.y + 0.4, p.z);
    ring.scale.setScalar(radius);
    ring.renderOrder = 5;
    this.scene.add(col, ring);
    this.warnings.set(id, { col, ring, t: 0, delay, p: p.clone() });
  }

  // lightning lands: draw a branching bolt and drop the warning
  strike(id, p) {
    const w = this.warnings.get(id);
    if (w) this.dropWarning(id, w);
    this.bolt(p, 1);
  }

  bolt(p, intensity) {
    const top = p.clone().add(new THREE.Vector3((Math.random() - 0.5) * 30, 240, (Math.random() - 0.5) * 30));
    const segs = [];
    this.chain(top, p, 14, 7, segs);
    // a couple of side branches
    for (let b = 0; b < 2; b++) {
      const from = segs[2 + Math.floor(Math.random() * 8)]?.[1];
      if (!from) continue;
      const to = from.clone().add(new THREE.Vector3((Math.random() - 0.5) * 70, -40 - Math.random() * 60, (Math.random() - 0.5) * 70));
      this.chain(from, to, 6, 5, segs, 0.5);
    }
    this.bolts.push({ segs, age: 0, life: 0.45, intensity });
  }

  chain(a, b, n, jitter, out, width = 1) {
    let prev = a.clone();
    for (let i = 1; i <= n; i++) {
      const k = i / n;
      const next = a.clone().lerp(b, k);
      if (i < n) next.add(TMP.set((Math.random() - 0.5) * jitter * 2, (Math.random() - 0.5) * jitter, (Math.random() - 0.5) * jitter * 2));
      out.push([prev, next, width]);
      prev = next;
    }
  }

  dropWarning(id, w) {
    this.scene.remove(w.col, w.ring);
    w.col.material.dispose();
    w.ring.material.dispose();
    this.warnings.delete(id);
  }

  clear() {
    for (const [id, w] of this.warnings) this.dropWarning(id, w);
    this.bolts = [];
    this.boltMesh.count = 0;
    this.level = 0;
    this.rain.visible = false;
    this.wave.hide();
  }

  update(dt, camera, level, wind) {
    this.level = level;
    this.updateRain(dt, camera, level, wind);

    for (const [id, w] of this.warnings) {
      w.t += dt;
      const k = Math.min(1, w.t / w.delay);
      const pulse = 0.5 + 0.5 * Math.sin(w.t * (8 + k * 22));
      w.col.material.opacity = (0.12 + 0.3 * k) * (0.6 + 0.4 * pulse);
      w.ring.material.opacity = 0.5 + 0.5 * pulse;
      w.ring.scale.setScalar(w.col.scale.x * (1.25 - 0.25 * k));
      if (w.t > w.delay + 1.5) this.dropWarning(id, w); // strike message never came
    }

    let n = 0;
    this.bolts = this.bolts.filter((b) => (b.age += dt) < b.life);
    for (const b of this.bolts) {
      const k = b.age / b.life;
      // flicker: on, dip, on again, fade
      const flick = k < 0.15 ? 1 : k < 0.3 ? 0.25 : 1 - (k - 0.3) / 0.7;
      for (const [a, c, width] of b.segs) {
        if (n >= 398) break;
        const len = a.distanceTo(c);
        Q.setFromUnitVectors(Z, DIR.copy(c).sub(a).normalize());
        const wdt = (0.7 + 0.8 * b.intensity) * width * (0.4 + 0.6 * flick);
        // white-hot core plus a wide blue glow around it
        M.compose(a, Q, S.set(wdt, wdt, len));
        this.boltMesh.setMatrixAt(n, M);
        this.boltMesh.setColorAt(n++, this.col.setRGB(0.95 * flick, 0.97 * flick, flick));
        M.compose(a, Q, S.set(wdt * 5, wdt * 5, len));
        this.boltMesh.setMatrixAt(n, M);
        this.boltMesh.setColorAt(n++, this.col.setRGB(0.18 * flick, 0.25 * flick, 0.55 * flick));
      }
    }
    this.boltMesh.count = n;
    this.boltMesh.visible = n > 0;
    if (n) {
      this.boltMesh.instanceMatrix.needsUpdate = true;
      this.boltMesh.instanceColor.needsUpdate = true;
    }
  }

  updateRain(dt, camera, level, wind) {
    this.rain.visible = level > 0.03;
    if (!this.rain.visible) return;
    const count = Math.floor(RAIN * Math.min(1, level));
    const cam = camera.position;
    // drops live in camera-relative space; shift them back when the camera moves
    if (!this.rainOrigin) this.rainOrigin = cam.clone();
    const mx = cam.x - this.rainOrigin.x;
    const my = cam.y - this.rainOrigin.y;
    const mz = cam.z - this.rainOrigin.z;
    this.rainOrigin.copy(cam);
    const vx = wind.x * 1.2;
    const vz = wind.z * 1.2;
    const d = this.drops;
    const out = this.rainPos;
    const wrap = (v, h) => (v > h ? v - 2 * h : v < -h ? v + 2 * h : v);
    for (let i = 0; i < count; i++) {
      const j = i * 3;
      d[j] = wrap(d[j] + vx * dt - mx, BOX);
      d[j + 1] = wrap(d[j + 1] - FALL * dt - my, BOX_Y);
      d[j + 2] = wrap(d[j + 2] + vz * dt - mz, BOX);
      const x = cam.x + d[j];
      const y = cam.y + d[j + 1];
      const z = cam.z + d[j + 2];
      const o = i * 6;
      out[o] = x;
      out[o + 1] = y;
      out[o + 2] = z;
      // streak points back along the drop's motion
      out[o + 3] = x - vx * 0.03;
      out[o + 4] = y + FALL * 0.03;
      out[o + 5] = z - vz * 0.03;
    }
    const geo = this.rain.geometry;
    geo.setDrawRange(0, count * 2);
    geo.attributes.position.needsUpdate = true;
    this.rainMat.opacity = 0.45 * Math.min(1, level * 1.5);
  }
}

const WAVE_COLS = 110; // across the wave (1100 m wide)
const WAVE_ROWS = 18; // along the travel direction
const WAVE_BACK = -110; // metres of water behind the crest
const WAVE_FRONT = 16; // the steep face in front of it
const FOAM = new THREE.Color(0.92, 0.96, 1);
const DEEP = new THREE.Color(0.01, 0.045, 0.06);
const BODY = new THREE.Color(0.02, 0.14, 0.17);

/**
 * The tsunami: a ribbon of water riding the terrain, rebuilt every frame around the current
 * crest position. Tall steep face, a foamy curling lip, and a slope of water trailing behind.
 */
class TsunamiWave {
  constructor(scene, hf, world) {
    this.hf = hf;
    this.water = world.waterLevel;
    const n = (WAVE_COLS + 1) * (WAVE_ROWS + 1);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage));
    const idx = [];
    for (let r = 0; r < WAVE_ROWS; r++) {
      for (let c = 0; c < WAVE_COLS; c++) {
        const a = r * (WAVE_COLS + 1) + c;
        const b = a + WAVE_COLS + 1;
        idx.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
    geo.setIndex(idx);
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.3, metalness: 0.0, side: THREE.DoubleSide, envMapIntensity: 0.7,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 3;
    scene.add(this.mesh);
    this.col = new THREE.Color();
  }

  // 0..1 height of the water at `d` metres ahead (+) or behind (-) the crest
  static profile(d) {
    if (d >= 0) return Math.max(0, 1 - (d / WAVE_FRONT) ** 1.6);
    const t = -d / -WAVE_BACK;
    return Math.max(0, 1 - t * 0.6 - t * t * 0.4) * (1 - 0.25 * Math.min(1, -d / 18));
  }

  hide() {
    this.mesh.visible = false;
  }

  update(front, dir, height, time) {
    const dx = Math.cos(dir);
    const dz = Math.sin(dir);
    const px = -dz;
    const pz = dx;
    const pos = this.mesh.geometry.attributes.position.array;
    const colr = this.mesh.geometry.attributes.color.array;
    let i = 0;
    for (let r = 0; r <= WAVE_ROWS; r++) {
      // rows packed tighter around the crest where the shape changes fastest
      const k = r / WAVE_ROWS;
      const d = WAVE_BACK + (WAVE_FRONT - WAVE_BACK) * (1 - (1 - k) ** 1.8);
      const prof = TsunamiWave.profile(d);
      for (let c = 0; c <= WAVE_COLS; c++) {
        const u = (c / WAVE_COLS - 0.5) * 1100;
        const wob = Math.sin(u * 0.03 + time * 1.7) * 2.5 + Math.sin(u * 0.011 - time * 0.9) * 4;
        const along = front + d + wob * Math.min(1, prof * 2);
        let x = dx * along + px * u;
        let z = dz * along + pz * u;
        const base = Math.max(this.hf.get(x, z), this.water);
        const h = prof * height * (0.9 + 0.1 * Math.sin(u * 0.05 + time * 2.3));
        // the lip curls forward over the face
        const curl = prof > 0.75 && d < 2 ? (prof - 0.75) * 4 * 7 : 0;
        x += dx * curl;
        z += dz * curl;
        pos[i * 3] = x;
        pos[i * 3 + 1] = prof < 0.02 ? base - 1.5 : base + h;
        pos[i * 3 + 2] = z;
        // foam on the crest and face, deep teal in the body
        const crest = d > -9 && d < 5 ? Math.max(0, (prof - 0.72) / 0.2) : 0;
        const streak = d > 0 ? 0.35 * prof * (0.5 + 0.5 * Math.sin(u * 0.21 + time * 3)) : 0;
        const foam = crest + streak;
        this.col.copy(DEEP).lerp(BODY, Math.min(1, prof * 1.4)).lerp(FOAM, Math.min(1, foam));
        colr[i * 3] = this.col.r;
        colr[i * 3 + 1] = this.col.g;
        colr[i * 3 + 2] = this.col.b;
        i++;
      }
    }
    const geo = this.mesh.geometry;
    geo.attributes.position.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
    geo.computeVertexNormals();
    this.mesh.visible = true;
  }

  // world point on the crest at offset `u` across the wave
  crest(front, dir, height, u, out = new THREE.Vector3()) {
    const x = Math.cos(dir) * front - Math.sin(dir) * u;
    const z = Math.sin(dir) * front + Math.cos(dir) * u;
    return out.set(x, Math.max(this.hf.get(x, z), this.water) + height * 0.95, z);
  }
}
