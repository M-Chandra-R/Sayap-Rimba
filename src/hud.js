import * as THREE from 'three';

const $ = (id) => document.getElementById(id);
const DIRS = ['U', 'TL', 'T', 'TG', 'S', 'BD', 'B', 'BL'];
const PX_PER_DEG = 2;

export class HUD {
  constructor(hf, world) {
    this.el = $('hud');
    this.hf = hf;
    this.world = world;
    this.strip = $('compass-strip');
    // three repetitions so the strip can scroll seamlessly
    let html = '';
    for (let rep = 0; rep < 3; rep++) {
      for (let d = 0; d < 360; d += 15) {
        const label = d % 45 === 0 ? DIRS[d / 45] : '·';
        html += `<span class="${d % 45 === 0 ? 'c' : ''}">${label}</span>`;
      }
    }
    this.strip.innerHTML = html;
    this.marker = $('target-marker');
    this.markerLabel = this.marker.querySelector('span');
    this.staminaEl = $('stamina');
    this.staminaFill = $('stamina-fill');
    this.spd = $('spd');
    this.alt = $('alt');
    this.objective = $('objective');
    this.modeTag = $('mode-tag');
    this.toastEl = $('toast');
    this.vignette = $('vignette');
    this.mini = $('minimap');
    this.ctx = this.mini.getContext('2d');
    this.mapImage = this.buildMap();
    this.toastTimer = 0;
    this.mapRange = 320; // metres across the minimap
    this.overlay = null; // optional (ctx, toMap, pxPerMetre) => void drawn on top of the minimap
  }

  buildMap() {
    const { n, data } = this.hf;
    const c = document.createElement('canvas');
    c.width = c.height = n;
    const g = c.getContext('2d');
    const img = g.createImageData(n, n);
    for (let r = 0; r < n; r++) {
      for (let col = 0; col < n; col++) {
        const h = data[r * n + col];
        const i = (r * n + col) * 4;
        let rgb;
        if (h < this.world.waterLevel) rgb = [40, 92, 104];
        else if (h > 90) rgb = [130, 132, 120];
        else {
          const t = Math.min(1, h / 90);
          rgb = [38 + 60 * t, 74 + 40 * t, 34 + 40 * t];
        }
        // hill shading
        const hx = data[r * n + Math.min(col + 1, n - 1)] - h;
        const sh = Math.max(0.6, Math.min(1.3, 1 - hx * 0.08));
        img.data[i] = rgb[0] * sh;
        img.data[i + 1] = rgb[1] * sh;
        img.data[i + 2] = rgb[2] * sh;
        img.data[i + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
    return c;
  }

  show(on) {
    this.el.classList.toggle('hidden', !on);
  }

  setMode(mode) {
    this.mode = mode;
    this.modeTag.textContent = { adventure: 'Mode Petualangan', free: 'Mode Jelajah Bebas', br: 'Battle Royale' }[mode] ?? '';
    this.staminaEl.style.visibility = mode === 'adventure' ? 'visible' : 'hidden';
    this.mapRange = mode === 'br' ? 560 : 320;
  }

  toast(msg, time = 2.8) {
    this.toastEl.textContent = msg;
    this.toastEl.classList.add('show');
    this.toastTimer = time;
  }

  update(dt, { bird, camera, target, adventure, sky, extra }) {
    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) this.toastEl.classList.remove('show');
    }
    // compass: heading measured clockwise from north (-Z)
    const heading = ((THREE.MathUtils.radToDeg(-bird.yaw) % 360) + 360) % 360;
    this.strip.style.transform = `translateX(${180 - (heading + 360) * PX_PER_DEG - 15}px)`;

    this.spd.textContent = Math.round(bird.speed * 3.6);
    this.alt.textContent = Math.max(0, Math.round(bird.altitude));
    const st = bird.stamina / 100;
    this.staminaFill.style.width = `${st * 100}%`;
    this.staminaEl.classList.toggle('low', st < 0.25);
    this.vignette.style.opacity = Math.min(1, Math.max(0, (bird.speed - 30) / 20)).toFixed(2);

    if (this.mode === 'adventure' && adventure) {
      if (adventure.won) this.objective.innerHTML = 'Misi selesai';
      else if (adventure.done) this.objective.innerHTML = 'Kembali ke <b>sarang</b>';
      else this.objective.innerHTML = `Bulu emas <b>${adventure.collected}/${adventure.total}</b>${target?.hint ? `<br><span class="muted">Terdekat: ${target.hint}</span>` : ''}`;
    } else {
      this.objective.innerHTML = `Waktu: <b>${sky.name}</b>${extra ? `<br><span class="muted">${extra}</span>` : ''}`;
    }

    this.updateMarker(camera, bird, target);
    this.drawMap(bird, adventure);
  }

  updateMarker(camera, bird, target) {
    if (!target) {
      this.marker.classList.add('hidden');
      return;
    }
    this.marker.classList.remove('hidden');
    const p = target.pos.clone().project(camera);
    const behind = p.z > 1;
    let x = p.x;
    let y = p.y;
    if (behind) {
      x = -x;
      y = -y;
    }
    const edge = behind || Math.abs(x) > 0.92 || Math.abs(y) > 0.88;
    if (edge) {
      const m = Math.max(Math.abs(x) / 0.92, Math.abs(y) / 0.85, 1e-3);
      x /= m;
      y /= m;
    }
    this.marker.classList.toggle('edge', edge);
    this.marker.style.left = `${(x * 0.5 + 0.5) * innerWidth}px`;
    this.marker.style.top = `${(-y * 0.5 + 0.5) * innerHeight}px`;
    const d = target.pos.distanceTo(bird.pos);
    this.markerLabel.textContent = `${target.label} · ${Math.round(d)} m`;
  }

  drawMap(bird, adventure) {
    if (this.mini.style.display === 'none') return;
    const g = this.ctx;
    const S = 180;
    const range = this.mapRange;
    const ppm = S / range;
    const mapScale = this.hf.step; // metres per map pixel
    g.save();
    g.clearRect(0, 0, S, S);
    g.beginPath();
    g.arc(S / 2, S / 2, S / 2, 0, Math.PI * 2);
    g.clip();
    g.fillStyle = '#0b120b';
    g.fillRect(0, 0, S, S);
    // north-up, centred on the bird
    const sx = (bird.pos.x + this.hf.half) / mapScale;
    const sz = (bird.pos.z + this.hf.half) / mapScale;
    const srcR = range / 2 / mapScale;
    g.imageSmoothingEnabled = true;
    g.drawImage(this.mapImage, sx - srcR, sz - srcR, srcR * 2, srcR * 2, 0, 0, S, S);
    const toMap = (p) => [S / 2 + (p.x - bird.pos.x) * ppm, S / 2 + (p.z - bird.pos.z) * ppm];
    if (adventure?.active) {
      for (const f of adventure.feathers) {
        if (f.userData.taken) continue;
        let [x, y] = toMap(f.position);
        const dx = x - S / 2;
        const dy = y - S / 2;
        const dist = Math.hypot(dx, dy);
        if (dist > S / 2 - 6) {
          x = S / 2 + (dx / dist) * (S / 2 - 6);
          y = S / 2 + (dy / dist) * (S / 2 - 6);
        }
        g.fillStyle = '#f2c14e';
        g.beginPath();
        g.arc(x, y, 3.5, 0, Math.PI * 2);
        g.fill();
      }
      if (adventure.done) {
        const [x, y] = toMap(adventure.nest.position);
        g.strokeStyle = '#9cf2ff';
        g.lineWidth = 2;
        g.beginPath();
        g.arc(x, y, 6, 0, Math.PI * 2);
        g.stroke();
      }
    }
    this.overlay?.(g, toMap, ppm);
    // player arrow
    g.translate(S / 2, S / 2);
    g.rotate(-bird.yaw);
    g.fillStyle = '#fff';
    g.beginPath();
    g.moveTo(0, -8);
    g.lineTo(5, 6);
    g.lineTo(0, 3);
    g.lineTo(-5, 6);
    g.closePath();
    g.fill();
    g.restore();
  }

  toggleMap() {
    this.mini.style.display = this.mini.style.display === 'none' ? '' : 'none';
  }
}
