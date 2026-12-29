import * as THREE from 'three';
import { Net } from './net.js';
import { Arsenal, LootField } from './arsenal.js';
import { RemoteBird, GUN_MOUNT } from './remote.js';
import { ParticlePool } from './particles.js';
import { Weather } from './weather.js';
import { Chat } from './chat.js';
import { foliageUniforms } from './foliage.js';
import { PowerFx, SkillBar, Fader } from './powers.js';
import {
  WEAPONS, WEAPON_IDS, SKILLS, POWERS, POWER_IDS, LOOT, MAX, BIRD_SCALE, HIT_RADIUS, PICKUP_RADIUS, FLAG, TICK_HZ, ZONE, EVENTS, EVENT_KINDS, tsunamiFront,
} from './shared/rules.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const UP = new THREE.Vector3(0, 1, 0);
const TRACER = { blaster: 0xffd23f, shotgun: 0xff8a3d, sniper: 0x8ff7ff, minigun: 0xfff07a };
const FLASH = { blaster: 1, shotgun: 1.8, sniper: 1.5, minigun: 0.9 };
const fmtTime = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
// compass names for where something comes from (north = -Z, east = +X)
const COMPASS = ['utara', 'timur laut', 'timur', 'tenggara', 'selatan', 'barat daya', 'barat', 'barat laut'];
const compassOf = (vx, vz) => COMPASS[((Math.round(Math.atan2(vx, -vz) / (Math.PI / 4)) % 8) + 8) % 8];
const eventNames = (list) => list.map((k) => EVENTS[k].name).join(', ');
const PHASE_LABEL = { waiting: 'Menunggu pemain', countdown: 'Bersiap', playing: 'Bertarung', ended: 'Ronde selesai' };

const ZONE_VERT = /* glsl */ `
  varying vec3 vW;
  void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
const ZONE_FRAG = /* glsl */ `
  uniform float uTime;
  varying vec3 vW;
  void main() {
    float a = atan(vW.z, vW.x);
    float s = 0.5 + 0.5 * sin(vW.y * 0.12 - uTime * 2.2 + a * 24.0);
    float s2 = 0.5 + 0.5 * sin(vW.y * 0.05 + uTime * 1.3 - a * 9.0);
    vec3 col = mix(vec3(0.55, 0.15, 1.0), vec3(1.0, 0.35, 0.65), s2);
    float alpha = (0.16 + 0.22 * s * s2) * (1.0 - smoothstep(60.0, 260.0, vW.y));
    gl_FragColor = vec4(col, alpha);
  }`;

/**
 * Online battle royale: lobby, syncing with the server, shooting, skills, loot, storm and HUD.
 * The local bird keeps its own flight physics; the server decides hits, damage and loot.
 */
export class Battle {
  constructor(ctx) {
    Object.assign(this, ctx); // scene, camera, bird, hf, world, fx, audio, hud, input, sky, weaponsScene, birdTemplate
    this.arsenal = new Arsenal(this.scene, this.weaponsScene);
    this.lootField = new LootField(this.scene, this.arsenal);
    this.fire = new ParticlePool(this.scene, 600, { additive: true });
    this.smoke = new ParticlePool(this.scene, 300);
    this.feathers = new ParticlePool(this.scene, 300, { kind: 'leaf' });
    this.remotes = new Map();
    this.eggs = new Map();
    this.active = false;
    this.net = null;

    // jetpack on the player's bird (all modes) + guns on the bird and as a first-person viewmodel
    this.jet = this.arsenal.jetpack();
    this.bird.model.add(this.jet);
    this.birdGuns = {};
    this.viewGuns = {};
    this.view = new THREE.Group();
    this.view.position.set(0.24, -0.26, -0.6);
    this.camera.add(this.view);
    for (const w of WEAPON_IDS) {
      const g = this.arsenal.gun(w);
      g.position.copy(GUN_MOUNT);
      g.visible = false;
      this.bird.model.add(g);
      this.birdGuns[w] = g;
      const v = this.arsenal.gun(w);
      v.scale.setScalar(0.42);
      v.visible = false;
      v.traverse((o) => {
        if (o.isMesh) {
          o.castShadow = false;
          o.receiveShadow = false;
        }
      });
      this.view.add(v);
      this.viewGuns[w] = v;
    }
    this.bubble = this.arsenal.shieldBubble();
    this.bubble.scale.setScalar(BIRD_SCALE * 1.1);
    this.scene.add(this.bubble);
    // own copies of the local bird's materials, so going invisible never touches the other birds
    const own = new Map();
    for (const root of [this.bird.model, this.view]) {
      root.traverse((o) => {
        if (!o.isMesh || o.material.isShaderMaterial) return;
        if (!own.has(o.material)) own.set(o.material, o.material.clone());
        o.material = own.get(o.material);
      });
    }
    this.bird.bodyMats = this.bird.bodyMats.map((m) => own.get(m) ?? m);
    this.selfFader = new Fader([this.bird.model, this.view]);
    this.powers = new PowerFx(this);
    this.skillBar = new SkillBar();
    this.bodyMat = null;
    this.bird.model.traverse((o) => {
      if (o.isMesh && o.material.name === 'bird_body') this.bodyMat = o.material;
    });
    this.bodyColor = this.bodyMat?.color.clone();

    // storm wall
    this.zoneMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 } }, vertexShader: ZONE_VERT, fragmentShader: ZONE_FRAG,
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    });
    this.zoneWall = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 128, 1, true).translate(0, 0.5, 0), this.zoneMat);
    this.zoneWall.frustumCulled = false;
    this.zoneWall.renderOrder = 3;
    this.zoneWall.visible = false;
    this.scene.add(this.zoneWall);
    this.zoneR = 0;

    this.weather = new Weather(this.scene, this.hf, this.world);
    this.chat = new Chat({
      onSend: (text) => this.net?.send({ t: 'chat', text }),
      onClose: (sent) => {
        // Enter counts as a user gesture, so the mouse can be grabbed again right away
        if (sent && this.chatRelock && this.active) this.input.dom.requestPointerLock?.()?.catch?.(() => {});
      },
    });

    this.dmgNums = [];
    this.feed = [];
    this.bindDom();
    this.resetMatch();
  }

  resetMatch() {
    this.inv = { hp: 100, armor: 0, ammo: 0, weapons: ['blaster'], egg: 0, shield: 0, heal: 0, ...Object.fromEntries(POWER_IDS.map((s) => [s, 0])) };
    this.powers.reset();
    this.weapon = 'blaster';
    this.alive = true;
    this.phase = 'waiting';
    this.phaseLeft = 0;
    this.zone = null;
    this.aliveCount = 0;
    this.nextFire = 0;
    this.nextEmpty = 0;
    this.spin = 0;
    this.kick = 0;
    this.sendT = 0;
    this.firedT = 0;
    this.myKills = 0;
    this.pendingPickup = new Map();
    this.spectate = null;
    this.hurtFlash = 0;
    this.hitT = 0;
    this.cooldowns = {};
    this.selPower = POWER_IDS[0]; // power fired by Q, cycled with Tab
    this.shieldT = 0;
    this.event = null;
    this.eventEnds = 0;
    this.storm = 0;
    this.stormWind = { dir: 0, speed: 0 };
    this.nextAmbientBolt = 0;
    this.weather.clear();
  }

  // ---------------------------------------------------------------- DOM / lobby
  bindDom() {
    this.dom = {
      hud: $('br-hud'), feed: $('br-feed'), room: $('br-room'), phase: $('br-phase'), alive: $('br-alive'),
      zone: $('br-zone'), hp: $('br-hp-fill'), hpText: $('br-hp-text'), armor: $('br-armor-fill'), armorText: $('br-armor-text'),
      fuel: $('br-fuel-fill'), wname: $('br-wname'), ammo: $('br-ammo'), slots: $('br-slots'),
      center: $('br-center'), hit: $('hitmarker'), hurt: $('br-hurt'), storm: $('br-storm'), death: $('br-death'),
      score: $('scoreboard'), end: $('br-end'), cross: $('crosshair'), kills: $('br-kills'), event: $('br-event'),
      spec: $('br-spectate'),
    };
    $('btn-spectate').addEventListener('click', () => this.closeDeath());
    $('mp-login-form').addEventListener('submit', (e) => {
      e.preventDefault();
      this.login($('mp-name').value);
    });
    $('mp-name').value = localStorage.getItem('sayap-name') || '';
    $('btn-mp-back').addEventListener('click', () => this.onExit?.());
    $('btn-lobby-back').addEventListener('click', () => {
      this.disconnect();
      this.onExit?.();
    });
    $('btn-create').addEventListener('click', () => {
      // quick events the new server may roll (all ticked by default)
      const events = [...document.querySelectorAll('#create-events input:checked')].map((i) => i.value);
      this.net?.send({ t: 'create', name: $('room-name').value, events });
    });
    $('btn-refresh').addEventListener('click', () => this.net?.send({ t: 'rooms' }));
    $('room-list').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-room]');
      if (b) this.net?.send({ t: 'join', id: b.dataset.room });
    });
    // T opens the chat on the keydown itself, so fast typing right after it lands in the box
    addEventListener('keydown', (e) => {
      if (e.code !== 'KeyT' || e.repeat || !this.active || this.paused || this.chat.open) return;
      if (e.target instanceof HTMLElement && e.target.matches('input, textarea')) return;
      e.preventDefault();
      this.openChat();
    });
  }

  async login(name) {
    name = name.trim();
    const err = $('mp-error');
    err.textContent = '';
    if (name.length < 2) {
      err.textContent = 'Username minimal 2 huruf.';
      return;
    }
    localStorage.setItem('sayap-name', name);
    $('btn-mp-join').disabled = true;
    try {
      if (!this.net?.connected) {
        this.net = new Net();
        this.handlers(this.net);
        await this.net.connect();
      }
      this.net.send({ t: 'hello', name });
    } catch (e) {
      err.textContent = `${e.message} Pastikan server game berjalan (docker compose up).`;
    } finally {
      $('btn-mp-join').disabled = false;
    }
  }

  disconnect() {
    this.leaveRoomLocal();
    this.net?.close();
    this.net = null;
  }

  renderLobby(m) {
    $('lobby-online').textContent = `${m.online} pemain online`;
    const phase = { waiting: 'Menunggu', countdown: 'Mulai sebentar lagi', playing: 'Sedang bertarung', ended: 'Selesai' };
    $('room-list').innerHTML = m.rooms.map((r) => `
      <div class="room">
        <div><b>${esc(r.name)}</b><span class="muted">${r.players ? `Host: ${esc(r.host)} · ${phase[r.phase] ?? r.phase}` : 'Kosong, jadilah host pertama'}</span>
          <span class="room-events">${r.events?.length ? `Event: ${esc(eventNames(r.events))}` : 'Tanpa quick event'}</span></div>
        <span class="count">${r.players}/${r.max}</span>
        <button data-room="${r.id}" ${r.players >= r.max ? 'disabled' : ''} class="primary">Gabung</button>
      </div>`).join('') || '<p class="muted">Belum ada server.</p>';
    this.renderBoard($('lobby-board'), m.board);
  }

  renderBoard(el, board) {
    el.innerHTML = `<tr><th>#</th><th>Burung</th><th>Menang</th><th>Kill</th><th>Main</th></tr>${board.map((s, i) => `
      <tr><td>${i + 1}</td><td>${esc(s.name)}</td><td>${s.wins}</td><td>${s.kills}</td><td>${s.games}</td></tr>`).join('')
      || '<tr><td colspan="5" class="muted">Belum ada data. Jadilah yang pertama!</td></tr>'}`;
  }

  // ---------------------------------------------------------------- network handlers
  handlers(net) {
    net.on('welcome', (m) => {
      this.myName = m.name;
      this.onLobby?.();
    });
    net.on('rooms', (m) => this.renderLobby(m));
    net.on('error', (m) => {
      $('mp-error').textContent = m.msg;
      $('lobby-error').textContent = m.msg;
      if (this.active) this.hud.toast(m.msg, 2.5);
    });
    net.on('close', () => {
      const was = this.active;
      this.leaveRoomLocal();
      this.net = null;
      this.onDisconnect?.(was ? 'Koneksi ke server terputus.' : '');
    });
    net.on('joined', (m) => this.enterRoom(m));
    net.on('pjoin', (m) => {
      this.addRemote(m);
      this.pushFeed(`<b>${esc(m.name)}</b> mendarat di server`);
    });
    net.on('pleave', (m) => {
      this.remotes.get(m.id)?.dispose();
      this.remotes.delete(m.id);
      this.pushFeed(`<b>${esc(m.name)}</b> kabur dari server`);
    });
    net.on('host', (m) => (this.hostId = m.id));
    net.on('phase', (m) => this.onPhase(m));
    net.on('snap', (m) => this.onSnap(m));
    net.on('spawn', (m) => this.onSpawn(m));
    net.on('inv', (m) => this.onInv(m));
    net.on('give', (m) => {
      if (m.fuel) this.bird.fuel = Math.min(100, this.bird.fuel + m.fuel);
    });
    net.on('fire', (m) => this.onRemoteFire(m));
    net.on('hit', (m) => this.onHit(m));
    net.on('hurt', (m) => this.onHurt(m));
    net.on('kill', (m) => this.onKill(m));
    net.on('egg', (m) => this.onEgg(m));
    net.on('boom', (m) => this.onBoom(m));
    net.on('shield', (m) => {
      const pos = this.posOf(m.id);
      if (m.id === this.me) this.shieldT = m.dur;
      if (pos) this.audio.shieldUp(...this.spatial(pos));
    });
    net.on('healed', (m) => {
      const pos = this.posOf(m.id);
      if (!pos) return;
      this.audio.heal(...this.spatial(pos));
      for (let i = 0; i < 24; i++) {
        this.fx.sparkle.spawn(pos.clone().add(new THREE.Vector3((Math.random() - 0.5) * 3, Math.random() * 2, (Math.random() - 0.5) * 3)),
          new THREE.Vector3(0, 2 + Math.random() * 2, 0), { life: 1, size: 0.5, color: [0.5, 1, 0.5], alpha: 1 });
      }
    });
    net.on('blocked', (m) => {
      const pos = this.posOf(m.id);
      if (pos) this.fx.sparkle.spawn(pos, new THREE.Vector3(0, 1, 0), { life: 0.4, size: 2.5, color: [0.4, 1, 1], alpha: 0.8 });
    });
    net.on('loot', (m) => {
      m.add.forEach((p) => this.lootField.add(p));
      if (m.rain) this.lootRain(m.add);
    });
    net.on('power', (m) => this.powers.onPower(m));
    net.on('poop', (m) => this.powers.onPoop(m));
    net.on('plop', (m) => this.powers.onPlop(m));
    net.on('splat', (m) => this.powers.onSplat(m));
    net.on('chat', (m) => this.onChat(m));
    net.on('event', (m) => this.onEvent(m.ev));
    net.on('bolt', (m) => this.onBolt(m));
    net.on('strike', (m) => this.onStrike(m));
    net.on('taken', (m) => this.onTaken(m));
    net.on('taunt', (m) => {
      if (m.id === this.me) {
        this.hud.toast(`Kamu: "${m.text}"`, 1.6);
        this.audio.squawk(1);
      } else {
        const r = this.remotes.get(m.id);
        if (!r) return;
        r.taunt(m.text);
        this.audio.squawk(...this.spatial(r.pos));
      }
    });
  }

  addRemote(info) {
    if (info.id === this.me || this.remotes.has(info.id)) return this.remotes.get(info.id);
    const r = new RemoteBird({ scene: this.scene, template: this.birdTemplate, arsenal: this.arsenal, info });
    this.remotes.set(info.id, r);
    return r;
  }

  enterRoom(m) {
    this.clearRemotes();
    this.resetMatch();
    this.room = m.room;
    this.me = m.you;
    this.hostId = m.host;
    this.phase = m.phase;
    this.phaseLeft = m.left;
    for (const p of m.players) {
      if (p.id === this.me) {
        this.myColor = p.color;
        this.alive = p.alive;
      } else this.addRemote(p);
    }
    this.lootField.set(m.pickups);
    this.active = true;
    this.feed = [];
    this.dom.feed.innerHTML = '';
    this.chat.clear();
    // a text field left focused on the lobby screen would swallow the controls
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    this.setupLocalBird(true);
    this.onEnter?.();
    this.dom.room.textContent = m.room.name;
    if (!this.alive) this.startSpectating(null, 'Kamu menonton pemain lain sampai ronde berikutnya dimulai.', 'Ronde sedang berjalan');
    this.hud.toast(`Masuk ke ${m.room.name}`, 2);
    const chatHow = document.body.classList.contains('touch') ? 'Ketuk ikon balon chat' : 'Tekan T';
    this.chat.system(`Selamat datang di ${m.room.name}. ${chatHow} untuk chat.`);
    this.roomEvents = m.events ?? EVENT_KINDS;
    this.chat.system(this.roomEvents.length ? `Quick event aktif: ${eventNames(this.roomEvents)}.` : 'Quick event dimatikan di server ini.');
    if (m.event) this.onEvent(m.event);
  }

  leaveRoom() {
    this.net?.send({ t: 'leave' });
    this.leaveRoomLocal();
  }

  leaveRoomLocal() {
    if (!this.active) return;
    this.active = false;
    this.clearRemotes();
    for (const e of this.eggs.values()) this.scene.remove(e.mesh);
    this.eggs.clear();
    this.lootField.clear();
    this.lootField.update(0, this.camera.position, false);
    this.powers.reset();
    this.selfFader.set(1);
    this.zoneWall.visible = false;
    this.bubble.visible = false;
    this.dom.death.classList.add('hidden');
    this.dom.end.classList.add('hidden');
    this.dom.score.classList.add('hidden');
    this.chat.clear();
    this.event = null;
    this.storm = 0;
    this.weather.clear();
    this.sky.setStorm(0);
    this.audio.setStorm(0);
    this.audio.setRoar(0);
    foliageUniforms.uWind.value = 1;
    this.setupLocalBird(false);
  }

  clearRemotes() {
    for (const r of this.remotes.values()) r.dispose();
    this.remotes.clear();
  }

  // battle birds are bigger, tinted, armed and watched over the shoulder
  setupLocalBird(on) {
    const b = this.bird;
    b.setScale(on ? BIRD_SCALE : 1);
    b.tpSide = on ? 1.4 : 0;
    b.tpLook = on ? 14 : 2.5;
    b.infinite = on;
    b.zoom = false;
    b.wind.set(0, 0, 0);
    b.turbulence = 0;
    b.model.visible = true;
    if (this.bodyMat) this.bodyMat.color.copy(on && this.myColor != null ? new THREE.Color(this.myColor) : this.bodyColor);
    for (const w of WEAPON_IDS) {
      this.birdGuns[w].visible = false;
      this.viewGuns[w].visible = false;
    }
    if (on) b.setCameraMode('third');
    this.dom.hud.classList.toggle('hidden', !on);
    document.body.classList.toggle('br', on);
  }

  // ---------------------------------------------------------------- server events
  onPhase(m) {
    const prev = this.phase;
    this.phase = m.phase;
    this.phaseLeft = m.left;
    if (m.host) this.hostId = m.host;
    if (m.players) {
      for (const p of m.players) {
        if (p.id === this.me) continue;
        const r = this.addRemote(p);
        if (r) r.kills = p.kills;
      }
    }
    if (m.pickups) this.lootField.set(m.pickups);
    if (m.phase === 'playing') {
      this.myKills = 0;
      this.dom.end.classList.add('hidden');
      this.flashCenter('BERTARUNG! Kumpulkan senjata & amunisi', 3);
      this.audio.chime(20);
    } else if (m.phase === 'countdown') {
      this.flashCenter(`Ronde dimulai dalam ${Math.ceil(m.left)} detik`, 2.5);
    } else if (m.phase === 'ended') {
      this.showResults(m);
    } else if (m.phase === 'waiting' && prev === 'ended') {
      this.dom.end.classList.add('hidden');
      this.flashCenter('Latihan bebas sampai ronde berikutnya', 2.5);
    }
  }

  showResults(m) {
    const won = m.winner?.id === this.me;
    $('br-end-title').textContent = m.winner ? (won ? 'RAJA LANGIT RIMBA! Kamu burung terakhir yang masih terbang!' : `${m.winner.name} jadi burung terakhir!`) : 'Semua burung tumbang. Badai menang.';
    $('br-end-table').innerHTML = `<tr><th>#</th><th>Burung</th><th>Kill</th><th>Damage</th></tr>${m.results.map((r, i) => `
      <tr class="${r.id === this.me ? 'me' : ''}"><td>${i + 1}</td><td>${esc(r.name)}${r.win ? ' 👑' : ''}</td><td>${r.kills}</td><td>${r.damage}</td></tr>`).join('')}`;
    this.renderBoard($('br-end-board'), m.board ?? []);
    this.dom.end.classList.remove('hidden');
    this.dom.death.classList.add('hidden');
    if (won) this.audio.chime(20);
  }

  onSnap(m) {
    this.zone = m.z;
    this.phaseLeft = m.left;
    this.aliveCount = m.alive;
    for (const a of m.ps) {
      if (a[0] === this.me) {
        this.myKills = a[11];
        continue;
      }
      let r = this.remotes.get(a[0]);
      if (!r) r = this.addRemote({ id: a[0], name: '???', color: 0xffffff });
      r.push(m.ts, a);
    }
  }

  onSpawn(m) {
    const b = this.bird;
    b.pos.set(m.p[0], m.p[1], m.p[2]);
    b.yaw = m.yaw;
    b.pitch = -0.15;
    b.roll = 0;
    b.speed = 22;
    b.vy = 0;
    b.mode = 'fly';
    b.fuel = 100;
    b.push.set(0, 0, 0);
    b.camPos.copy(b.pos);
    b.model.visible = true;
    this.alive = true;
    this.spectate = null;
    this.dom.death.classList.add('hidden');
  }

  onInv(m) {
    const before = this.inv.weapons.length;
    this.inv = { ...this.inv, ...m };
    if (!this.inv.weapons.includes(this.weapon)) this.setWeapon('blaster');
    if (m.weapons.length > before) this.setWeapon(m.weapons[m.weapons.length - 1]);
    if (m.hp <= 0 && this.alive && this.phase === 'playing') this.alive = false;
  }

  onTaken(m) {
    const it = this.lootField.remove(m.id);
    this.pendingPickup.delete(m.id);
    if (m.by !== this.me || !it) return;
    const def = LOOT[it.type];
    this.audio.pickup();
    if (def.power) {
      // nothing usable selected yet: jump to the new one so Q just works
      if (this.inv[this.selPower] < 1) this.selPower = it.type;
      const how = document.body.classList.contains('touch') ? 'ketuk ikonnya' : this.selPower === it.type ? 'tekan Q' : 'Tab pilih, Q pakai';
      this.hud.toast(`Skill ${def.name} +1 (punya ${this.inv[it.type] + 1}) · ${how}`, 2);
      return;
    }
    const gain =Object.entries(def.give).map(([k, v]) => `+${v} ${{ ammo: 'amunisi', armor: 'armor', fuel: 'nitro', egg: 'telur bom', shield: 'perisai', heal: 'cacing' }[k]}`).join(', ');
    this.hud.toast(def.weapon ? `Senjata baru: ${def.name}! (${gain})` : `${def.name} · ${gain}`, 1.8);
  }

  onRemoteFire(m) {
    const r = this.remotes.get(m.id);
    const o = new THREE.Vector3(...m.o);
    let from = o;
    if (r?.root.visible) {
      r.setWeapon(m.w);
      this.arsenal.flashGun(r.gun, FLASH[m.w]);
      from = this.arsenal.muzzleWorld(r.gun);
    }
    for (const e of m.e) {
      const end = new THREE.Vector3(...e);
      this.arsenal.tracer(from, end, { color: TRACER[m.w], width: m.w === 'sniper' ? 0.14 : 0.09, beam: m.w === 'sniper' });
      this.impact(end, false);
    }
    this.audio.gun(m.w, ...this.spatial(o));
  }

  onHit(m) {
    this.hitT = m.kill ? 0.45 : 0.14;
    this.dom.hit.classList.toggle('kill', !!m.kill);
    this.audio.hitmark(m.kill);
    const r = this.remotes.get(m.target);
    if (r) {
      this.damageNumber(r.pos.clone().add(new THREE.Vector3(0, 1.5, 0)), m.dmg, m.kill);
      for (let i = 0; i < 4; i++) this.featherPuff(r.pos, r.color, 1);
    }
  }

  onHurt(m) {
    this.hurtFlash = Math.min(1, this.hurtFlash + 0.25 + m.dmg / 60);
    this.bird.shake = Math.min(1, this.bird.shake + m.dmg / 80);
    this.audio.hurt();
  }

  onKill(m) {
    const killer = m.k ? `<b>${esc(m.kn)}</b> ` : '';
    const victim = `<b>${esc(m.vn)}</b>`;
    const line = m.cause === 'zone' || !m.k ? `${victim} ${esc(m.verb)}` : `${killer}${esc(m.verb)} ${victim}`;
    this.pushFeed(line, m.v === this.me || m.k === this.me);
    const p = new THREE.Vector3(...m.p);
    const r = this.remotes.get(m.v);
    const color = m.v === this.me ? this.myColor : r?.color;
    for (let i = 0; i < 6; i++) this.featherPuff(p, color ?? 0xffffff, 6);
    this.audio.squawk(...this.spatial(p));
    if (m.k === this.me && m.v !== this.me) this.flashCenter(`KAMU ${m.verb.toUpperCase()} ${m.vn.toUpperCase()}!`, 2);
    if (m.v === this.me) this.die(m);
  }

  die(m) {
    this.alive = false;
    this.bird.model.visible = false;
    this.bird.zoom = false;
    this.powers.onDeath();
    const by = m.k ? `${m.kn} ${m.verb} kamu!` : `Kamu ${m.verb}.`;
    this.startSpectating(m.k || null, `${by} Peringkat #${m.alive + 1}`);
  }

  // the result dialog stays until the player presses Spectate; the cursor is freed to click it
  startSpectating(id, text, title = 'KAMU TUMBANG!') {
    this.spectate = id && this.remotes.has(id) ? id : this.pickSpectate(0);
    $('br-death-title').textContent = title;
    $('br-death-text').textContent = text;
    this.dom.death.classList.remove('hidden');
    this.input.releaseLock();
  }

  closeDeath() {
    this.dom.death.classList.add('hidden');
    $('btn-spectate').blur();
  }

  // main.js keeps the game running (no pause screen) while one of these needs the mouse
  get wantsCursor() {
    return this.chat.open || !this.dom.death.classList.contains('hidden');
  }

  pickSpectate(dir) {
    const ids = [...this.remotes.values()].filter((r) => r.alive).map((r) => r.id);
    if (!ids.length) return null;
    const i = ids.indexOf(this.spectate);
    return ids[((i < 0 ? 0 : i + dir) % ids.length + ids.length) % ids.length];
  }

  onEgg(m) {
    const mesh = this.arsenal.src.pk_egg.clone(true);
    mesh.scale.setScalar(1.3);
    this.scene.add(mesh);
    this.eggs.set(m.id, { mesh, p: new THREE.Vector3(...m.o), v: new THREE.Vector3(...m.v), spin: Math.random() * 6 });
    if (m.by !== this.me) this.audio.plop();
  }

  onBoom(m) {
    const e = this.eggs.get(m.id);
    if (e) this.scene.remove(e.mesh);
    this.eggs.delete(m.id);
    const p = new THREE.Vector3(...m.p);
    this.explosion(p, SKILLS.egg.radius);
  }

  explosion(p, radius) {
    this.arsenal.blast(p, radius);
    for (let i = 0; i < 70; i++) {
      const v = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.8, Math.random() - 0.5).normalize().multiplyScalar(6 + Math.random() * 14);
      const hot = Math.random();
      this.fire.spawn(p, v, { life: 0.5 + Math.random() * 0.6, size: 1.6 + Math.random() * 2, color: [1, 0.4 + hot * 0.5, 0.1 * hot], alpha: 1, drag: 2.5 });
    }
    // comedic egg yolk + shell bits
    for (let i = 0; i < 26; i++) {
      const v = new THREE.Vector3(Math.random() - 0.5, Math.random(), Math.random() - 0.5).normalize().multiplyScalar(5 + Math.random() * 8);
      const yolk = Math.random() < 0.6;
      this.feathers.spawn(p, v, { life: 2, size: 0.5 + Math.random() * 0.4, color: yolk ? [1, 0.78, 0.1] : [0.97, 0.94, 0.86], alpha: 1, gravity: 9, drag: 0.8 });
    }
    for (let i = 0; i < 20; i++) {
      const v = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.6 + 0.2, Math.random() - 0.5).multiplyScalar(5);
      this.smoke.spawn(p, v, { life: 2.5, size: 4 + Math.random() * 3, color: [0.22, 0.2, 0.2], alpha: 0.55, drag: 1.2 });
    }
    this.audio.explosion(...this.spatial(p, 400));
    if (this.alive) {
      const d = this.bird.pos.distanceTo(p);
      if (d < radius * 1.6) {
        const push = this.bird.pos.clone().sub(p).normalize().multiplyScalar(26 * (1 - d / (radius * 1.6))).add(UP.clone().multiplyScalar(8));
        this.bird.knock(push);
      } else if (d < 80) this.bird.shake = Math.min(1, this.bird.shake + (1 - d / 80) * 0.4);
    }
  }

  // ---------------------------------------------------------------- chat
  onChat(m) {
    const mine = m.id === this.me;
    this.chat.add({ name: m.name, color: m.color, text: m.text, mine });
    const r = this.remotes.get(m.id);
    if (r) {
      // speech bubble over the bird, trimmed to fit the name tag
      r.taunt(m.text.length > 30 ? `${m.text.slice(0, 29)}…` : m.text);
      r.tauntT = 4;
    }
    if (!mine && this.audio.ctx) this.audio.tone([1400, 1700], { dur: 0.06, vol: 0.03, type: 'triangle' });
  }

  openChat() {
    this.chatRelock = this.input.locked;
    this.chat.show();
    // the pointer is released so the cursor can reach the text box; main.js skips the pause for this
    this.input.releaseLock();
  }

  // ---------------------------------------------------------------- quick events
  onEvent(ev) {
    const prev = this.event;
    this.event = ev;
    if (!ev) {
      if (prev?.kind === 'tempest') {
        this.flashCenter('Badai reda. Langit kembali tenang', 2.5);
        this.chat.system('Badai Hebat sudah reda.');
      } else if (prev?.kind === 'tsunami') this.chat.system('Tsunami sudah lewat. Aman untuk mendarat lagi.');
      return;
    }
    this.eventEnds = performance.now() + ev.left * 1000;
    if (ev.kind === 'tempest') {
      this.stormWind = { dir: ev.dir, speed: ev.wind };
      if (ev.state === 'warn') {
        this.flashCenter(`AWAS! BADAI HEBAT dalam ${Math.ceil(ev.left)} detik`, 3);
        this.chat.system('Badai Hebat mendekat: angin kencang, turbulensi, dan petir. Terbang rendah atau berlindung di kanopi!');
        this.audio.thunder(500, 0);
      } else {
        this.flashCenter('BADAI HEBAT! Pegang senjatamu erat-erat', 2.5);
      }
    } else if (ev.kind === 'lootrain') {
      if (ev.state === 'warn') {
        this.flashCenter(`HUJAN LOOT dalam ${Math.ceil(ev.left)} detik! Cek tanda emas di peta`, 3);
        this.chat.system('Hujan Loot! Peti-peti akan jatuh di titik emas pada peta mini.');
      } else this.flashCenter('Loot berjatuhan dari langit!', 2);
    } else if (ev.kind === 'tsunami') {
      // the wave travels along dir, so it comes from the opposite side
      const from = compassOf(-Math.cos(ev.dir), -Math.sin(ev.dir));
      if (ev.state === 'warn') {
        this.flashCenter(`AWAS! TSUNAMI dari arah ${from} dalam ${Math.ceil(ev.left)} detik. TERBANG TINGGI!`, 3.5);
        this.chat.system(`Tsunami datang dari arah ${from}! Ombak setinggi ${EVENTS.tsunami.height} m menyapu seluruh peta. Jangan diam di tanah, terbanglah tinggi.`);
        this.audio.thunder(400, 0);
      } else this.flashCenter('TSUNAMI! Naik, naik, NAIK!', 2.5);
    }
  }

  onBolt(m) {
    const p = new THREE.Vector3(...m.p);
    this.weather.warn(m.id, p, EVENTS.tempest.boltRadius, m.delay);
    const [vol, pan] = this.spatial(p, 160);
    this.audio.crackle(vol, pan);
  }

  onStrike(m) {
    const p = new THREE.Vector3(...m.p);
    this.weather.strike(m.id, p);
    this.lightning(p, true);
  }

  // flash, thunder, sparks; `hit` bolts also scorch the ground and shove nearby birds
  lightning(p, hit) {
    const d = this.camera.position.distanceTo(p);
    this.sky.setStorm(this.storm, Math.max(0.35, 1 - d / 500));
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
    this.audio.thunder(d, THREE.MathUtils.clamp(right.dot(p.clone().sub(this.camera.position).normalize()), -1, 1) * 0.8);
    if (!hit) return;
    this.arsenal.blast(p, 7);
    for (let i = 0; i < 30; i++) {
      const v = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.9, Math.random() - 0.5).normalize().multiplyScalar(6 + Math.random() * 10);
      this.fire.spawn(p, v, { life: 0.3 + Math.random() * 0.3, size: 0.5 + Math.random() * 0.6, color: [0.7, 0.8, 1], alpha: 1, drag: 3 });
    }
    for (let i = 0; i < 8; i++) {
      this.smoke.spawn(p, new THREE.Vector3((Math.random() - 0.5) * 3, 2 + Math.random() * 2, (Math.random() - 0.5) * 3),
        { life: 2, size: 3 + Math.random() * 2, color: [0.2, 0.2, 0.22], alpha: 0.5, drag: 1.2 });
    }
    if (this.alive) {
      const b = this.bird;
      const hd = Math.hypot(b.pos.x - p.x, b.pos.z - p.z);
      if (hd < EVENTS.tempest.boltRadius * 1.8) {
        b.knock(new THREE.Vector3(b.pos.x - p.x, 0, b.pos.z - p.z).normalize().multiplyScalar(14).add(new THREE.Vector3(0, 6, 0)));
      } else if (d < 90) b.shake = Math.min(1, b.shake + (1 - d / 90) * 0.5);
    }
  }

  lootRain(items) {
    for (const it of items) {
      const p = new THREE.Vector3(it.x, it.y, it.z);
      for (let i = 0; i < 6; i++) {
        const from = p.clone().add(new THREE.Vector3(0, 30 + i * 4, 0));
        this.fx.sparkle.spawn(from, new THREE.Vector3(0, -32, 0), { life: 0.9 + i * 0.12, size: 0.9, color: [1, 0.82, 0.3], alpha: 1 });
      }
    }
    const c = items[0];
    if (c && this.spatial(new THREE.Vector3(c.x, c.y, c.z), 400)[0] > 0.05) this.audio.chime(20);
  }

  // storm strength ramps in and out; wind swings around its base direction and gusts
  updateWeather(dt) {
    const ev = this.event;
    const target = ev?.kind === 'tempest' && this.phase === 'playing' ? (ev.state === 'on' ? 1 : 0.3) : 0;
    this.storm += (target - this.storm) * Math.min(1, dt * (target > this.storm ? 0.5 : 0.35));
    if (target === 0 && this.storm < 0.01) this.storm = 0;
    const s = this.storm;
    const t = performance.now() / 1000;
    const gust = THREE.MathUtils.clamp(0.7 + 0.3 * Math.sin(t * 1.3) * Math.sin(t * 0.41 + 1) + 0.25 * Math.sin(t * 3.1), 0.3, 1.3);
    const dir = this.stormWind.dir + Math.sin(t * 0.21) * 0.5 + Math.sin(t * 0.67) * 0.2;
    const speed = this.stormWind.speed * s * gust;
    const b = this.bird;
    b.wind.set(Math.sin(dir) * speed, 0, Math.cos(dir) * speed);
    b.turbulence = this.alive ? s * gust : 0;
    // distant lightning for mood (no damage)
    if (s > 0.6) {
      this.nextAmbientBolt -= dt;
      if (this.nextAmbientBolt <= 0) {
        this.nextAmbientBolt = 2 + Math.random() * 5;
        const a = Math.random() * Math.PI * 2;
        const r = 160 + Math.random() * 260;
        const x = this.camera.position.x + Math.cos(a) * r;
        const z = this.camera.position.z + Math.sin(a) * r;
        const p = new THREE.Vector3(x, Math.max(this.hf.get(x, z), this.world.waterLevel), z);
        this.weather.bolt(p, 0.6);
        this.lightning(p, false);
      }
    }
    this.weather.update(dt, this.camera, s, b.wind);
    this.sky.setStorm(s);
    this.audio.setStorm(s);
    foliageUniforms.uWind.value = 1 + 2.2 * s * gust; // trees and grass thrash in the storm
    this.updateTsunami(dt, t);
  }

  // crest position follows the server's clock (event start + elapsed), so everyone sees the same wave
  tsunamiState() {
    const ev = this.event;
    if (ev?.kind !== 'tsunami' || ev.state !== 'on' || this.phase !== 'playing') return null;
    const def = EVENTS.tsunami;
    const elapsed = def.dur - Math.max(0, (this.eventEnds - performance.now()) / 1000);
    return { front: tsunamiFront(elapsed), dir: ev.dir, dx: Math.cos(ev.dir), dz: Math.sin(ev.dir) };
  }

  updateTsunami(dt, t) {
    const w = this.tsunamiState();
    if (!w) {
      this.weather.wave.hide();
      this.audio.setRoar(0);
      return;
    }
    const def = EVENTS.tsunami;
    this.weather.wave.update(w.front, w.dir, def.height, t);
    const cam = this.camera.position;
    // roar grows as the crest closes in (distance along the travel axis)
    const gap = Math.abs(cam.x * w.dx + cam.z * w.dz - w.front);
    this.audio.setRoar(Math.max(0, 1 - gap / 260));
    // spray along the crest near the camera
    const across = -cam.x * w.dz + cam.z * w.dx;
    for (let i = 0; i < 4; i++) {
      if (gap > 220) break;
      const p = this.weather.wave.crest(w.front, w.dir, def.height, across + (Math.random() - 0.5) * 160);
      const v = new THREE.Vector3(w.dx * 14, 6 + Math.random() * 6, w.dz * 14).add(new THREE.Vector3((Math.random() - 0.5) * 6, 0, (Math.random() - 0.5) * 6));
      this.smoke.spawn(p, v, { life: 1.4, size: 3 + Math.random() * 3, color: [0.9, 0.95, 1], alpha: 0.55, gravity: 6, drag: 0.8 });
    }
    // caught by the wave: shoved along with it, tumbled, splashed (the server deals the damage)
    const b = this.bird;
    if (!this.alive) return;
    const d = b.pos.x * w.dx + b.pos.z * w.dz - w.front;
    const ground = Math.max(this.hf.get(b.pos.x, b.pos.z), this.world.waterLevel);
    if (d > def.band[0] && d < def.band[1] && b.pos.y < ground + def.height) {
      this.waveHitT = (this.waveHitT ?? 0) - dt;
      if (this.waveHitT <= 0) {
        this.waveHitT = 0.4;
        b.knock(new THREE.Vector3(w.dx * 20, 11, w.dz * 20));
        b.roll += (Math.random() - 0.5) * 1.5;
        for (let i = 0; i < 14; i++) {
          const v = new THREE.Vector3((Math.random() - 0.5) * 10, 4 + Math.random() * 8, (Math.random() - 0.5) * 10);
          this.fx.splash.spawn(b.pos, v, { life: 0.9, size: 0.6 + Math.random() * 0.6, color: [0.85, 0.93, 1], alpha: 0.85, gravity: 12, drag: 0.4 });
        }
        this.audio.splash(1);
      }
    }
  }

  // ---------------------------------------------------------------- helpers
  posOf(id) {
    if (id === this.me) return this.bird.pos;
    return this.remotes.get(id)?.pos ?? null;
  }

  // volume + stereo pan for a world-space sound source
  spatial(p, range = 280) {
    const d = this.camera.position.distanceTo(p);
    const vol = Math.pow(Math.max(0, 1 - d / range), 1.5);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
    const dir = p.clone().sub(this.camera.position).normalize();
    return [vol, THREE.MathUtils.clamp(right.dot(dir), -1, 1) * 0.8];
  }

  featherPuff(p, color, n) {
    const c = new THREE.Color(color);
    for (let i = 0; i < n; i++) {
      const v = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.8, Math.random() - 0.5).normalize().multiplyScalar(3 + Math.random() * 4);
      this.feathers.spawn(p, v, { life: 2.5, size: 0.35 + Math.random() * 0.25, color: [c.r, c.g, c.b], alpha: 1, gravity: 1.5, drag: 1.8, sway: 4 });
    }
  }

  impact(p, bird) {
    if (bird) return;
    for (let i = 0; i < 3; i++) {
      this.smoke.spawn(p, new THREE.Vector3((Math.random() - 0.5) * 2, 1 + Math.random(), (Math.random() - 0.5) * 2),
        { life: 0.7, size: 0.8 + Math.random() * 0.6, color: [0.45, 0.38, 0.3], alpha: 0.6, drag: 2 });
    }
    this.fx.sparkle.spawn(p, new THREE.Vector3(0, 1, 0), { life: 0.15, size: 0.6, color: [1, 0.8, 0.4], alpha: 1 });
  }

  pushFeed(html, mine = false) {
    this.feed.unshift({ html, t: 7, mine });
    this.feed = this.feed.slice(0, 6);
    this.dom.feed.innerHTML = this.feed.map((f) => `<div class="${f.mine ? 'mine' : ''}">${f.html}</div>`).join('');
  }

  flashCenter(text, t) {
    this.dom.center.textContent = text;
    this.dom.center.classList.add('show');
    this.centerT = t;
  }

  damageNumber(p, dmg, kill) {
    const el = document.createElement('div');
    el.className = `dmg-num${kill ? ' kill' : ''}`;
    el.textContent = kill ? `${dmg} 💀` : dmg;
    this.dom.hud.appendChild(el);
    this.dmgNums.push({ el, p, t: 0, dx: (Math.random() - 0.5) * 30 });
  }

  setWeapon(w) {
    if (!this.inv.weapons.includes(w) || this.weapon === w) return;
    this.weapon = w;
    this.net?.send({ t: 'weapon', w });
    this.spin = 0;
  }

  // local hitscan for drawing our own tracers (the server decides the real hit)
  traceLocal(o, d, range) {
    let bt = range;
    let bird = false;
    for (const r of this.remotes.values()) {
      if (!r.alive) continue;
      const oc = r.pos.clone().sub(o);
      const tca = oc.dot(d);
      if (tca < 0) continue;
      const d2 = oc.lengthSq() - tca * tca;
      if (d2 > HIT_RADIUS * HIT_RADIUS) continue;
      const t = tca - Math.sqrt(HIT_RADIUS * HIT_RADIUS - d2);
      if (t < bt) {
        bt = t;
        bird = true;
      }
    }
    for (let s = 2; s < bt; s += 2) {
      const x = o.x + d.x * s;
      const y = o.y + d.y * s;
      const z = o.z + d.z * s;
      if (y < Math.max(this.hf.get(x, z), this.world.waterLevel - 0.3)) {
        bt = s;
        bird = false;
        break;
      }
    }
    return { end: o.clone().addScaledVector(d, bt), bird };
  }

  // ---------------------------------------------------------------- per-frame (any mode): jetpack + held gun
  updateLocalCosmetics(dt) {
    const b = this.bird;
    const fp = b.cameraMode === 'first';
    const power = b.boosting ? 1 : 0;
    this.arsenal.setJet(this.jet, power, dt);
    this.jet.visible = !fp && b.model.visible;
    this.audio.setJet(power * (this.alive || !this.active ? 1 : 0));
    if (b.boosting && b.model.visible) {
      for (const a of this.jet.userData.anchors) {
        const p = a.getWorldPosition(new THREE.Vector3());
        const back = b.fwd.clone().multiplyScalar(-1);
        // small sparks + a thin smoke trail; anything bigger sits between the chase camera and the bird
        const v = back.clone().multiplyScalar(6 + Math.random() * 4).add(new THREE.Vector3((Math.random() - 0.5) * 1.5, (Math.random() - 0.5) * 1.5, (Math.random() - 0.5) * 1.5)).addScaledVector(b.vel, 0.8);
        this.fire.spawn(p, v, { life: 0.16 + Math.random() * 0.1, size: (0.16 + Math.random() * 0.14) * b.k, color: [1, 0.5 + Math.random() * 0.3, 0.12], alpha: 0.7, drag: 3 });
        if (Math.random() < 0.25) this.smoke.spawn(p, back.clone().multiplyScalar(3).addScaledVector(b.vel, 0.85), { life: 0.6, size: 0.35 * b.k, color: [0.55, 0.55, 0.55], alpha: 0.12, drag: 1.5 });
      }
    }
    this.arsenal.update(dt);
    this.fire.update(dt);
    this.smoke.update(dt);
    this.feathers.update(dt);
  }

  // ---------------------------------------------------------------- per-frame (battle)
  update(dt, input, { paused = false } = {}) {
    const b = this.bird;
    this.paused = paused;
    // while typing the bird glides on its own, like when paused
    const idle = paused || this.chat.open;
    input = idle ? DUMMY_INPUT : input;
    if (this.alive) {
      b.update(dt, input);
      if (!idle) this.handleCombatInput(dt, input);
    } else {
      this.updateSpectator(dt, input, idle);
    }
    this.updateWeather(dt);
    this.chat.update();
    const now = performance.now();
    const serverNow = this.net?.serverNow() ?? now;
    for (const r of this.remotes.values()) r.update(dt, serverNow);

    // held gun: on the bird in third person, as a viewmodel in first person
    const fp = b.cameraMode === 'first';
    for (const w of WEAPON_IDS) {
      this.birdGuns[w].visible = this.alive && !fp && w === this.weapon;
      this.viewGuns[w].visible = this.alive && fp && w === this.weapon && !b.zoom;
    }
    const spinTarget = (input.button(0) || input.down('KeyF')) && !paused ? 30 : 0;
    this.barrelSpin = (this.barrelSpin ?? 0) + (spinTarget - (this.barrelSpin ?? 0)) * Math.min(1, dt * 3);
    this.arsenal.updateGun(this.birdGuns[this.weapon], dt, this.barrelSpin);
    this.arsenal.updateGun(this.viewGuns[this.weapon], dt, this.barrelSpin);
    this.kick = Math.max(0, this.kick - dt * 3);
    const bobT = now / 1000;
    this.view.position.set(0.24 + Math.sin(bobT * 1.7) * 0.005, -0.26 + Math.cos(bobT * 2.3) * 0.006 - this.kick * 0.1, -0.6 + this.kick * 0.4);
    this.view.rotation.set(this.kick * 0.6, 0.07, 0); // toe the barrel in towards the crosshair

    // shield bubble around the local bird
    this.shieldT = Math.max(0, this.shieldT - dt);
    this.bubble.visible = this.alive && this.shieldT > 0 && !fp;
    this.bubble.position.copy(b.pos);

    this.updateEggs(dt);
    this.powers.update(dt);
    this.selfFader.set(this.alive ? this.powers.selfAlpha() : 1);
    this.lootField.update(dt, this.camera.position);
    if (this.alive && !paused) this.autoPickup(now);
    this.updateZone(dt);
    this.sendState(dt);
    this.updateHud(dt, input, idle);
  }

  handleCombatInput(dt, input) {
    const b = this.bird;
    // weapon slots
    for (const w of WEAPON_IDS) if (input.hit(`Digit${WEAPONS[w].slot}`)) this.setWeapon(w);
    if (input.mouse.wheel) {
      const own = WEAPON_IDS.filter((w) => this.inv.weapons.includes(w));
      const i = own.indexOf(this.weapon);
      this.setWeapon(own[(i + Math.sign(input.mouse.wheel) + own.length) % own.length]);
    }
    b.zoom = this.weapon === 'sniper' && input.button(2);
    // skills
    const now = performance.now();
    const ready = (s) => now > (this.cooldowns[s] ?? 0);
    if (input.hit(SKILLS.egg.key)) {
      if (this.inv.egg < 1) this.hud.toast('Telur bom habis! Cari telur di peta', 1.4);
      else if (ready('egg')) {
        const dir = this.camera.getWorldDirection(new THREE.Vector3());
        const o = b.pos.clone().addScaledVector(dir, 2.5 * b.k);
        const v = dir.multiplyScalar(SKILLS.egg.speed).addScaledVector(b.vel, 0.6).add(new THREE.Vector3(0, 5, 0));
        this.net.send({ t: 'skill', s: 'egg', o: o.toArray(), v: v.toArray() });
        this.cooldowns.egg = now + SKILLS.egg.cooldown * 1000;
        this.audio.plop();
      }
    }
    if (input.hit(SKILLS.shield.key)) {
      if (this.inv.shield < 1) this.hud.toast('Tidak punya perisai gelembung', 1.4);
      else if (ready('shield')) {
        this.net.send({ t: 'skill', s: 'shield' });
        this.cooldowns.shield = now + SKILLS.shield.cooldown * 1000;
      }
    }
    if (input.hit(SKILLS.heal.key)) {
      if (this.inv.heal < 1) this.hud.toast('Tidak punya cacing sehat', 1.4);
      else if (this.inv.hp >= MAX.hp) this.hud.toast('Darahmu masih penuh', 1.2);
      else if (ready('heal')) {
        this.net.send({ t: 'skill', s: 'heal' });
        this.cooldowns.heal = now + SKILLS.heal.cooldown * 1000;
      }
    }
    if (input.hit('Tab')) this.cyclePower();
    if (input.hit('KeyQ')) this.usePower(this.selPower, now);
    for (const s of POWER_IDS) if (input.hit(POWERS[s].key)) {
      this.selPower = s;
      this.usePower(s, now);
    }
    if (input.hit('KeyB')) this.net.send({ t: 'taunt' });
    if (input.hit('Enter') && this.hostId === this.me && (this.phase === 'waiting' || this.phase === 'countdown')) this.net.send({ t: 'start' });
    this.tryFire(dt, input, now);
  }

  // next power in stock (or just the next one when nothing is in stock)
  cyclePower() {
    const i = POWER_IDS.indexOf(this.selPower);
    const order = POWER_IDS.map((_, k) => POWER_IDS[(i + 1 + k) % POWER_IDS.length]);
    this.selPower = order.find((s) => this.inv[s] > 0) ?? order[0];
    const n = this.inv[this.selPower];
    this.hud.toast(`Skill: ${POWERS[this.selPower].name} (${n ? `×${n}` : 'kosong'}) · Q pakai`, 1.1);
  }

  usePower(s, now) {
    const def = POWERS[s];
    if (this.inv[s] < 1) {
      this.hud.toast(`Belum punya ${def.name}. Cari orb bercahaya di peta`, 1.6);
      return;
    }
    const wait = ((this.cooldowns[s] ?? 0) - now) / 1000;
    if (wait > 0) {
      this.hud.toast(`${def.name} belum siap (${Math.ceil(wait)} dtk)`, 1.2);
      return;
    }
    const msg = { t: 'skill', s };
    if (s === 'poop') {
      // lobbed along the aim like the egg, a little slower and loopier
      const b = this.bird;
      const dir = this.camera.getWorldDirection(new THREE.Vector3());
      msg.o = b.pos.clone().addScaledVector(dir, 2.5 * b.k).toArray();
      msg.v = dir.multiplyScalar(def.speed).addScaledVector(b.vel, 0.6).add(new THREE.Vector3(0, 4, 0)).toArray();
      this.powers.sfx('poop');
    }
    this.net.send(msg);
    this.cooldowns[s] = now + def.cooldown * 1000;
  }

  tryFire(dt, input, now) {
    const w = WEAPONS[this.weapon];
    const held = input.button(0) || input.down('KeyF');
    if (this.weapon === 'minigun') this.spin = held ? Math.min(1, this.spin + dt / 0.35) : Math.max(0, this.spin - dt / 0.6);
    if (!held || now < this.nextFire) return;
    if (this.weapon === 'minigun' && this.spin < 1) return;
    if (this.inv.ammo < w.ammo) {
      if (now > this.nextEmpty) {
        this.audio.empty();
        this.hud.toast('Amunisi habis! Cari peti amunisi kuning', 1.4);
        this.nextEmpty = now + 600;
      }
      return;
    }
    this.nextFire = now + 1000 / w.rate;
    this.inv.ammo -= w.ammo;
    this.firedT = 0.25;
    const cam = this.camera;
    const o = cam.position.clone();
    const fwd = cam.getWorldDirection(new THREE.Vector3());
    const right = new THREE.Vector3().crossVectors(fwd, UP).normalize();
    const up = new THREE.Vector3().crossVectors(right, fwd);
    const spread = this.bird.zoom ? w.spread * 0.2 : w.spread;
    const dirs = [];
    for (let i = 0; i < w.pellets; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random()) * spread;
      dirs.push(fwd.clone().addScaledVector(right, Math.cos(a) * r).addScaledVector(up, Math.sin(a) * r).normalize());
    }
    const r3 = (v) => Math.round(v * 1000) / 1000;
    this.net.send({ t: 'fire', w: this.weapon, o: o.toArray().map(r3), d: dirs.map((d) => d.toArray().map(r3)) });
    // visuals
    const fp = this.bird.cameraMode === 'first';
    const gun = fp ? this.viewGuns[this.weapon] : this.birdGuns[this.weapon];
    this.arsenal.flashGun(gun, FLASH[this.weapon] * (fp ? 0.5 : 1));
    gun.updateMatrixWorld(true);
    const muzzle = this.arsenal.muzzleWorld(gun);
    for (const d of dirs) {
      const { end, bird } = this.traceLocal(o, d, w.range);
      this.arsenal.tracer(muzzle, end, { color: TRACER[this.weapon], width: this.weapon === 'sniper' ? 0.12 : 0.07, beam: this.weapon === 'sniper' });
      this.impact(end, bird);
    }
    this.audio.gun(this.weapon, 0.9, 0);
    this.bird.recoil(w.recoil);
    this.kick = Math.min(1, this.kick + w.kick * 2);
  }

  autoPickup(now) {
    for (const it of this.lootField.nearest(this.bird.pos, PICKUP_RADIUS)) {
      if ((this.pendingPickup.get(it.id) ?? 0) > now) continue;
      this.pendingPickup.set(it.id, now + 600);
      this.net.send({ t: 'pickup', id: it.id });
    }
  }

  updateEggs(dt) {
    for (const e of this.eggs.values()) {
      e.v.y -= SKILLS.egg.gravity * dt;
      e.p.addScaledVector(e.v, dt);
      const g = Math.max(this.hf.get(e.p.x, e.p.z), this.world.waterLevel) + 0.3;
      if (e.p.y < g) {
        e.p.y = g;
        e.v.set(0, 0, 0);
      }
      e.spin += dt * 9;
      e.mesh.position.copy(e.p);
      e.mesh.rotation.set(e.spin, e.spin * 0.7, 0);
      if (Math.random() < 0.5) this.fire.spawn(e.p.clone().add(new THREE.Vector3(0, 1.3, 0)), new THREE.Vector3(0, 1.5, 0), { life: 0.25, size: 0.4, color: [1, 0.7, 0.2], alpha: 1 });
    }
  }

  updateZone(dt) {
    this.zoneMat.uniforms.uTime.value += dt;
    const z = this.zone;
    if (!z || this.phase !== 'playing') {
      this.zoneWall.visible = false;
      this.dom.storm.style.opacity = 0;
      return;
    }
    this.zoneR = this.zoneR ? this.zoneR + (z[2] - this.zoneR) * Math.min(1, dt * 4) : z[2];
    this.zoneWall.visible = true;
    this.zoneWall.position.set(z[0], -40, z[1]);
    this.zoneWall.scale.set(Math.max(0.1, this.zoneR), 700, Math.max(0.1, this.zoneR));
    const p = this.alive ? this.bird.pos : this.camera.position;
    const out = Math.hypot(p.x - z[0], p.z - z[1]) > this.zoneR;
    this.outside = this.alive && out;
    this.dom.storm.style.opacity = this.outside ? 1 : 0;
  }

  sendState(dt) {
    this.firedT = Math.max(0, this.firedT - dt);
    this.sendT += dt;
    if (!this.alive || this.sendT < 1 / TICK_HZ) return;
    this.sendT = 0;
    const b = this.bird;
    let f = 0;
    if (b.boosting) f |= FLAG.boost;
    if (b.mode === 'ground') f |= FLAG.ground;
    if (b.flapping) f |= FLAG.flap;
    if (this.firedT > 0) f |= FLAG.firing;
    const r2 = (v) => Math.round(v * 100) / 100;
    this.net.send({ t: 's', p: [r2(b.pos.x), r2(b.pos.y), r2(b.pos.z)], y: r2(b.yaw), pi: r2(b.pitch), r: r2(b.roll), f });
  }

  updateSpectator(dt, input, paused) {
    if (!paused && (input.hit('Space') || input.hit('KeyD') || input.hit('ArrowRight'))) this.spectate = this.pickSpectate(1);
    if (!paused && (input.hit('KeyA') || input.hit('ArrowLeft'))) this.spectate = this.pickSpectate(-1);
    let t = this.remotes.get(this.spectate);
    if (!t || !t.alive) {
      this.spectate = this.pickSpectate(0);
      t = this.remotes.get(this.spectate);
    }
    const cam = this.camera;
    if (t) {
      const back = new THREE.Vector3(Math.sin(t.yaw), 0, Math.cos(t.yaw)).multiplyScalar(11);
      const want = t.pos.clone().add(back).add(new THREE.Vector3(0, 4, 0));
      want.y = Math.max(want.y, this.hf.get(want.x, want.z) + 1.5);
      cam.position.lerp(want, Math.min(1, dt * 4));
      cam.lookAt(t.pos);
      const how = document.body.classList.contains('touch') ? 'ketuk ◀ ▶ untuk ganti' : 'A/D untuk ganti';
      const label = `Menonton <b>${esc(t.name)}</b> · ${how}`;
      if (label !== this.specLabel) this.dom.spec.innerHTML = this.specLabel = label;
    } else {
      // nobody left to watch: slow orbit
      const a = performance.now() / 8000;
      cam.position.set(Math.cos(a) * 120, 90, Math.sin(a) * 120);
      cam.lookAt(0, 20, 0);
      const label = 'Menunggu ronde berikutnya…';
      if (label !== this.specLabel) this.dom.spec.innerHTML = this.specLabel = label;
    }
  }

  // ---------------------------------------------------------------- HUD
  updateHud(dt, input, paused) {
    const d = this.dom;
    const inv = this.inv;
    this.hurtFlash = Math.max(0, this.hurtFlash - dt * 1.5);
    d.hurt.style.opacity = this.hurtFlash.toFixed(2);
    this.hitT = Math.max(0, this.hitT - dt);
    d.hit.style.opacity = this.hitT > 0 ? 1 : 0;
    d.cross.classList.toggle('zoom', !!this.bird.zoom);
    d.cross.style.display = this.alive ? '' : 'none';
    // small "watching X" tag once the death dialog is dismissed
    d.spec.classList.toggle('hidden', this.alive || !d.death.classList.contains('hidden') || !d.end.classList.contains('hidden'));
    if (this.centerT > 0) {
      this.centerT -= dt;
      if (this.centerT <= 0) d.center.classList.remove('show');
    }

    d.hp.style.width = `${Math.max(0, inv.hp)}%`;
    d.hpText.textContent = Math.max(0, Math.ceil(inv.hp));
    d.armor.style.width = `${inv.armor}%`;
    d.armorText.textContent = Math.ceil(inv.armor);
    d.fuel.style.width = `${this.bird.fuel}%`;
    d.wname.textContent = WEAPONS[this.weapon].name;
    d.ammo.textContent = inv.ammo;
    d.ammo.classList.toggle('low', inv.ammo < 30);
    d.kills.textContent = this.myKills;
    const slots = WEAPON_IDS.map((w) => `<span class="${w === this.weapon ? 'on' : ''} ${inv.weapons.includes(w) ? '' : 'off'}"><kbd>${WEAPONS[w].slot}</kbd>${WEAPONS[w].name}</span>`).join('');
    if (slots !== this.lastSlots) d.slots.innerHTML = this.lastSlots = slots;
    const now = performance.now();
    // selected power ran out: move Q to one that still has stock
    if (inv[this.selPower] < 1) this.selPower = POWER_IDS.find((s) => inv[s] > 0) ?? this.selPower;
    this.skillBar.update(inv, this.selPower, (s) => ((this.cooldowns[s] ?? 0) - now) / 1000, (s) => this.powers.active(s));

    d.alive.textContent = this.phase === 'playing' ? `${this.aliveCount} burung tersisa` : `${this.remotes.size + 1} burung di server`;
    let ph = PHASE_LABEL[this.phase] ?? this.phase;
    if (this.phase === 'countdown') ph = `Mulai dalam ${Math.ceil(this.phaseLeft)} dtk`;
    if (this.phase === 'ended') ph = `Ronde baru dalam ${Math.ceil(this.phaseLeft)} dtk`;
    if (this.phase === 'waiting') ph = this.hostId === this.me ? 'Menunggu pemain · Enter = mulai' : 'Menunggu pemain lain';
    d.phase.textContent = ph;
    const z = this.zone;
    if (this.phase === 'playing' && z) {
      const stage = Math.min(z[8], ZONE.stages.length - 1);
      d.zone.textContent = z[8] >= ZONE.stages.length ? 'Badai menutup semuanya!' : z[7] ? `Badai menyusut! ${fmtTime(z[6])}` : `Badai menyusut dalam ${fmtTime(z[6])} · fase ${stage + 1}`;
      d.zone.classList.toggle('alert', !!z[7] || this.outside);
    } else d.zone.textContent = '';
    const ev = this.event;
    if (ev && this.phase === 'playing') {
      const left = Math.max(0, (this.eventEnds - performance.now()) / 1000);
      const name = EVENTS[ev.kind].name;
      d.event.textContent = ev.state === 'warn' ? `${name} datang dalam ${Math.ceil(left)} dtk` : `${name} · ${fmtTime(left)}`;
      d.event.dataset.kind = ev.kind;
    } else d.event.textContent = '';

    // kill feed fades out
    let changed = false;
    for (const f of this.feed) {
      f.t -= dt;
      if (f.t <= 0) changed = true;
    }
    if (changed) {
      this.feed = this.feed.filter((f) => f.t > 0);
      d.feed.innerHTML = this.feed.map((f) => `<div class="${f.mine ? 'mine' : ''}">${f.html}</div>`).join('');
    }

    // floating damage numbers
    this.dmgNums = this.dmgNums.filter((n) => {
      n.t += dt;
      if (n.t > 0.9) {
        n.el.remove();
        return false;
      }
      const s = n.p.clone().project(this.camera);
      if (s.z > 1) {
        n.el.style.opacity = 0;
        return true;
      }
      n.el.style.left = `${(s.x * 0.5 + 0.5) * innerWidth + n.dx * n.t}px`;
      n.el.style.top = `${(-s.y * 0.5 + 0.5) * innerHeight - n.t * 60}px`;
      n.el.style.opacity = 1 - Math.max(0, n.t - 0.5) / 0.4;
      return true;
    });

    // scoreboard while L is held (Tab cycles skills)
    const showScore = !paused && input.down('KeyL') && d.end.classList.contains('hidden');
    d.score.classList.toggle('hidden', !showScore);
    if (showScore) {
      const rows = [{ name: this.myName, kills: this.myKills, alive: this.alive, me: true },
        ...[...this.remotes.values()].map((r) => ({ name: r.name, kills: r.kills, alive: r.alive }))]
        .sort((a, b) => b.kills - a.kills);
      $('scoreboard-table').innerHTML = `<tr><th>Burung</th><th>Kill</th><th>Status</th></tr>${rows.map((r) => `
        <tr class="${r.me ? 'me' : ''}"><td>${esc(r.name)}</td><td>${r.kills}</td><td>${r.alive ? 'Terbang' : 'Tumbang'}</td></tr>`).join('')}`;
      $('scoreboard-room').textContent = this.room?.name ?? '';
    }
  }

  // minimap overlay: storm circles + birds who are shooting (noise gives you away)
  drawMapOverlay(g, toMap, ppm) {
    const z = this.zone;
    if (z && this.phase === 'playing') {
      const [x, y] = toMap({ x: z[0], z: z[1] });
      g.strokeStyle = 'rgba(190, 110, 255, 0.95)';
      g.lineWidth = 2;
      g.beginPath();
      g.arc(x, y, this.zoneR * ppm, 0, Math.PI * 2);
      g.stroke();
      const [nx, ny] = toMap({ x: z[3], z: z[4] });
      g.strokeStyle = 'rgba(255, 255, 255, 0.8)';
      g.setLineDash([4, 4]);
      g.beginPath();
      g.arc(nx, ny, z[5] * ppm, 0, Math.PI * 2);
      g.stroke();
      g.setLineDash([]);
    }
    const ev = this.event;
    if (ev?.kind === 'lootrain' && this.phase === 'playing') {
      // pulsing gold ring where the loot falls
      const [x, y] = toMap({ x: ev.x, z: ev.z });
      const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 180);
      g.strokeStyle = `rgba(255, 205, 60, ${0.6 + 0.4 * pulse})`;
      g.lineWidth = 2.5;
      g.beginPath();
      g.arc(x, y, Math.max(5, EVENTS.lootrain.spread * ppm) + pulse * 3, 0, Math.PI * 2);
      g.stroke();
      g.fillStyle = '#ffd23f';
      g.beginPath();
      g.arc(x, y, 3, 0, Math.PI * 2);
      g.fill();
    }
    const tw = this.tsunamiState();
    if (tw) {
      const half = 600;
      const a = toMap({ x: tw.dx * tw.front - tw.dz * half, z: tw.dz * tw.front + tw.dx * half });
      const b = toMap({ x: tw.dx * tw.front + tw.dz * half, z: tw.dz * tw.front - tw.dx * half });
      g.strokeStyle = 'rgba(80, 190, 255, 0.95)';
      g.lineWidth = 4;
      g.beginPath();
      g.moveTo(a[0], a[1]);
      g.lineTo(b[0], b[1]);
      g.stroke();
    } else if (ev?.kind === 'tsunami' && ev.state === 'warn' && this.phase === 'playing') {
      // dashed line from the side it will come from, ending at the player
      const me = this.alive ? this.bird.pos : this.camera.position;
      const c = toMap(me);
      const tail = toMap({ x: me.x - Math.cos(ev.dir) * 140, z: me.z - Math.sin(ev.dir) * 140 });
      g.strokeStyle = 'rgba(80, 190, 255, 0.9)';
      g.lineWidth = 3;
      g.setLineDash([6, 4]);
      g.beginPath();
      g.moveTo(tail[0], tail[1]);
      g.lineTo(c[0], c[1]);
      g.stroke();
      g.setLineDash([]);
    }
    for (const w of this.weather.warnings.values()) {
      const [x, y] = toMap(w.p);
      g.fillStyle = 'rgba(160, 200, 255, 0.9)';
      g.beginPath();
      g.arc(x, y, Math.max(3, EVENTS.tempest.boltRadius * ppm), 0, Math.PI * 2);
      g.fill();
    }
    this.powers.drawMap(g, toMap);
    for (const r of this.remotes.values()) {
      if (!r.alive || !(r.flags & FLAG.firing)) continue;
      const [x, y] = toMap(r.pos);
      g.fillStyle = '#ff4a3a';
      g.beginPath();
      g.arc(x, y, 3.5, 0, Math.PI * 2);
      g.fill();
    }
  }
}

const DUMMY_INPUT = {
  down: () => false, hit: () => false, axis: () => 0, button: () => false,
  mouse: { dx: 0, dy: 0, wheel: 0 }, usingMouse: false,
};
