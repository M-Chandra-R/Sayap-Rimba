import {
  WEAPONS, WEAPON_IDS, MAX, START, ARMOR_ABSORB, SKILLS, POWERS, POWER_IDS, POWER_SPAWN, LOOT, PICKUP_RADIUS, ZONE, PHASE_TIME, WORLD_LIMIT,
  HIT_RADIUS, MIN_PLAYERS_AUTO, MAX_PLAYERS, KILL_VERBS, TAUNTS, PLAYER_COLORS, FLAG, EVENTS, EVENT_KINDS, CHAT, tsunamiFront, clampNum,
} from '../src/shared/rules.js';

const now = () => performance.now();
const rand = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const vec = (a) => (Array.isArray(a) && a.length === 3 && a.every(finite) ? { x: a[0], y: a[1], z: a[2] } : null);
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const r2 = (v) => Math.round(v * 100) / 100;
// testing knobs: EVENT_DELAY=5 starts quick events every 5 s, EVENT_KIND=tempest|lootrain|tsunami forces one kind
const EVENT_DELAY = Number(process.env.EVENT_DELAY) || 0;
const EVENT_KIND = EVENTS[process.env.EVENT_KIND] ? process.env.EVENT_KIND : null;

/**
 * One battle royale match ("server" in the in-game list). The server owns health, inventory,
 * loot, the storm and all damage; clients own their own flight and just report where they are.
 */
export class Room {
  constructor({ id, name, hf, world, board, persistent = false, events = EVENT_KINDS }) {
    this.id = id;
    this.name = name;
    this.hf = hf;
    this.world = world;
    this.board = board;
    this.persistent = persistent;
    this.events = EVENT_KINDS.filter((k) => events.includes(k)); // quick events this room may roll
    this.players = new Map();
    this.hostId = null;
    this.phase = 'waiting';
    this.phaseEnds = 0;
    this.forced = false;
    this.pickups = new Map();
    this.eggs = [];
    this.poops = [];
    this.nextPower = 0;
    this.zone = null;
    this.nextId = 1;
    this.zoneTick = 0;
    this.roundStartCount = 0;
    this.event = null;
    this.nextEvent = 0;
    this.bolts = [];
    this.spawnLoot();
  }

  // ---------------------------------------------------------------- membership
  summary() {
    const host = this.players.get(this.hostId);
    return { id: this.id, name: this.name, players: this.players.size, max: MAX_PLAYERS, phase: this.phase, host: host?.name ?? '-', events: this.events };
  }

  get full() {
    return this.players.size >= MAX_PLAYERS;
  }

  add(c) {
    // unique name inside the room
    let name = c.baseName;
    for (let k = 2; [...this.players.values()].some((p) => p.name.toLowerCase() === name.toLowerCase()); k++) name = `${c.baseName}${k}`;
    c.name = name;
    const used = new Set([...this.players.values()].map((p) => p.colorIdx));
    c.colorIdx = PLAYER_COLORS.findIndex((_, i) => !used.has(i));
    c.room = this;
    c.p = { x: 0, y: 60, z: 0 };
    c.v = { x: 0, y: 0, z: 0 };
    c.lastState = 0;
    c.chatTimes = [];
    c.yaw = c.pitch = c.roll = 0;
    c.flags = 0;
    c.wIdx = 0;
    c.kills = c.deaths = c.damage = 0;
    c.lastFire = {};
    this.resetLoadout(c);
    // mid-round joiners watch until the next round
    c.alive = this.phase === 'waiting' || this.phase === 'countdown';
    this.players.set(c.id, c);
    if (!this.hostId) this.hostId = c.id;
    c.send({
      t: 'joined', room: { id: this.id, name: this.name }, you: c.id, host: this.hostId,
      phase: this.phase, left: this.phaseLeft(),
      players: [...this.players.values()].map((p) => this.pubInfo(p)),
      pickups: [...this.pickups.values()],
      event: this.eventInfo(),
      events: this.events,
    });
    this.broadcast({ t: 'pjoin', ...this.pubInfo(c) }, c);
    this.sendInv(c);
    if (c.alive) this.spawn(c, true);
  }

  remove(c) {
    if (!this.players.delete(c.id)) return;
    c.room = null;
    this.broadcast({ t: 'pleave', id: c.id, name: c.name });
    if (this.hostId === c.id) {
      this.hostId = this.players.keys().next().value ?? null;
      this.broadcast({ t: 'host', id: this.hostId });
    }
    if (this.phase === 'playing') this.checkEnd();
  }

  pubInfo(p) {
    return { id: p.id, name: p.name, color: PLAYER_COLORS[p.colorIdx] ?? 0xffffff, alive: p.alive, kills: p.kills };
  }

  resetLoadout(c) {
    c.hp = START.hp;
    c.armor = START.armor;
    c.ammo = START.ammo;
    c.egg = START.egg;
    c.shield = START.shield;
    c.heal = START.heal;
    for (const s of POWER_IDS) c[s] = START[s];
    c.weapons = new Set(START.weapons);
    c.shieldUntil = 0;
    c.invisUntil = 0;
    c.lastSkill = {};
  }

  // ---------------------------------------------------------------- messaging
  broadcast(msg, except) {
    const s = JSON.stringify(msg);
    for (const p of this.players.values()) if (p !== except) p.sendRaw(s);
  }

  sendInv(c) {
    c.send({ t: 'inv', hp: Math.ceil(c.hp), armor: Math.ceil(c.armor), ammo: c.ammo, weapons: [...c.weapons], egg: c.egg, shield: c.shield, heal: c.heal,
      ...Object.fromEntries(POWER_IDS.map((s) => [s, c[s]])) });
  }

  phaseLeft() {
    return this.phaseEnds ? Math.max(0, (this.phaseEnds - now()) / 1000) : 0;
  }

  setPhase(phase, seconds = 0, extra = {}) {
    this.phase = phase;
    this.phaseEnds = seconds ? now() + seconds * 1000 : 0;
    this.broadcast({ t: 'phase', phase, left: seconds, host: this.hostId, ...extra });
  }

  // ---------------------------------------------------------------- client messages
  handle(c, m) {
    switch (m.t) {
      case 's': return this.onState(c, m);
      case 'fire': return this.onFire(c, m);
      case 'skill': return this.onSkill(c, m);
      case 'pickup': return this.onPickup(c, m);
      case 'weapon': if (c.weapons.has(m.w)) c.wIdx = WEAPON_IDS.indexOf(m.w); return;
      case 'taunt': return this.broadcast({ t: 'taunt', id: c.id, text: pick(TAUNTS) });
      case 'chat': return this.onChat(c, m);
      case 'start':
        if (c.id === this.hostId && (this.phase === 'waiting' || this.phase === 'countdown')) {
          this.forced = true;
          this.setPhase('countdown', PHASE_TIME.quickStart);
        }
        return;
      default:
    }
  }

  onState(c, m) {
    const p = vec(m.p);
    if (!p) return;
    const lim = this.hf.half;
    const np = { x: clampNum(p.x, -lim, lim), y: clampNum(p.y, -20, 400), z: clampNum(p.z, -lim, lim) };
    // rough velocity, used to lead lightning bolts; teleports (respawns) are ignored
    const t = now();
    const sdt = (t - c.lastState) / 1000;
    if (sdt > 0.02 && sdt < 0.5) {
      const v = { x: (np.x - c.p.x) / sdt, y: (np.y - c.p.y) / sdt, z: (np.z - c.p.z) / sdt };
      if (Math.hypot(v.x, v.y, v.z) < 120) c.v = v;
    }
    c.lastState = t;
    c.p = np;
    c.yaw = finite(m.y) ? m.y : 0;
    c.pitch = finite(m.pi) ? m.pi : 0;
    c.roll = finite(m.r) ? m.r : 0;
    c.flags = (m.f | 0) & ~(FLAG.alive | FLAG.shield | FLAG.invis);
  }

  // Hitscan: the shooter sends the camera ray(s); the server finds who (or what terrain) they hit
  onFire(c, m) {
    const w = WEAPONS[m.w];
    if (!w || !c.alive || !c.weapons.has(m.w)) return;
    const t = now();
    if (t - (c.lastFire[m.w] ?? 0) < (1000 / w.rate) * 0.7) return;
    if (c.ammo < w.ammo) return;
    const o = vec(m.o);
    if (!o || dist(o, c.p) > 20 || !Array.isArray(m.d)) return;
    c.lastFire[m.w] = t;
    c.ammo -= w.ammo;
    c.flags |= FLAG.firing;
    const ends = [];
    const dealt = new Map();
    for (const raw of m.d.slice(0, w.pellets)) {
      const d = vec(raw);
      if (!d) continue;
      const len = Math.hypot(d.x, d.y, d.z) || 1;
      d.x /= len; d.y /= len; d.z /= len;
      let best = null;
      let bt = w.range;
      for (const p of this.players.values()) {
        if (p === c || !p.alive) continue;
        const ox = p.p.x - o.x;
        const oy = p.p.y - o.y;
        const oz = p.p.z - o.z;
        const tca = ox * d.x + oy * d.y + oz * d.z;
        if (tca < 0) continue;
        const d2 = ox * ox + oy * oy + oz * oz - tca * tca;
        if (d2 > HIT_RADIUS * HIT_RADIUS) continue;
        const th = tca - Math.sqrt(HIT_RADIUS * HIT_RADIUS - d2);
        if (th < bt) {
          bt = th;
          best = p;
        }
      }
      const tg = this.terrainHit(o, d, bt);
      if (tg < bt) {
        bt = tg;
        best = null;
      }
      ends.push([r2(o.x + d.x * bt), r2(o.y + d.y * bt), r2(o.z + d.z * bt)]);
      if (best) dealt.set(best, (dealt.get(best) ?? 0) + w.dmg);
    }
    this.broadcast({ t: 'fire', id: c.id, w: m.w, o: [r2(o.x), r2(o.y), r2(o.z)], e: ends }, c);
    for (const [target, dmg] of dealt) this.damage(target, dmg, c, m.w);
    this.sendInv(c);
  }

  terrainHit(o, d, maxT) {
    const step = 2.5;
    for (let s = step; s < maxT; s += step) {
      const x = o.x + d.x * s;
      const y = o.y + d.y * s;
      const z = o.z + d.z * s;
      if (y < Math.max(this.hf.get(x, z), this.world.waterLevel - 0.3)) return s;
    }
    return Infinity;
  }

  onChat(c, m) {
    // one line of plain text: no control/bidi characters, collapsed whitespace
    const text = String(m.text ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, '')
      .replace(/\s+/g, ' ').trim().slice(0, CHAT.max);
    if (!text) return;
    const t = now();
    c.chatTimes = c.chatTimes.filter((x) => t - x < CHAT.per * 1000);
    if (c.chatTimes.length >= CHAT.burst) {
      c.send({ t: 'error', msg: 'Pelan-pelan, paruhmu kepanasan. Tunggu sebentar.' });
      return;
    }
    c.chatTimes.push(t);
    this.broadcast({ t: 'chat', id: c.id, name: c.name, color: PLAYER_COLORS[c.colorIdx] ?? 0xffffff, text });
  }

  onSkill(c, m) {
    if (POWERS[m.s]) return this.onPower(c, m);
    const sk = SKILLS[m.s];
    if (!sk || !c.alive || c[m.s] < 1) return;
    const t = now();
    if (t - (c.lastSkill[m.s] ?? 0) < sk.cooldown * 1000) return;
    c.lastSkill[m.s] = t;
    if (m.s === 'egg') {
      const o = vec(m.o);
      const v = vec(m.v);
      if (!o || !v || dist(o, c.p) > 20) return;
      const sp = Math.hypot(v.x, v.y, v.z);
      if (sp > 120) return;
      c.egg -= 1;
      const egg = { id: this.nextId++, by: c.id, p: o, v, age: 0 };
      this.eggs.push(egg);
      this.broadcast({ t: 'egg', id: egg.id, by: c.id, o: [o.x, o.y, o.z], v: [v.x, v.y, v.z] });
    } else if (m.s === 'shield') {
      c.shield -= 1;
      c.shieldUntil = t + sk.duration * 1000;
      this.broadcast({ t: 'shield', id: c.id, dur: sk.duration });
    } else if (m.s === 'heal') {
      if (c.hp >= MAX.hp) return;
      c.heal -= 1;
      c.hp = Math.min(MAX.hp, c.hp + sk.amount);
      this.broadcast({ t: 'healed', id: c.id });
    }
    this.sendInv(c);
  }

  // power skills: the server checks stock and cooldown, clients draw the effects
  onPower(c, m) {
    const sk = POWERS[m.s];
    if (!c.alive || !(c[m.s] >= 1)) return;
    const t = now();
    if (t - (c.lastSkill[m.s] ?? -Infinity) < sk.cooldown * 1000) return;
    if (m.s === 'poop') {
      const o = vec(m.o);
      const v = vec(m.v);
      if (!o || !v || dist(o, c.p) > 20 || Math.hypot(v.x, v.y, v.z) > 120) return;
      const poop = { id: this.nextId++, by: c.id, p: o, v, age: 0 };
      this.poops.push(poop);
      this.broadcast({ t: 'poop', id: poop.id, by: c.id, o: [o.x, o.y, o.z], v: [v.x, v.y, v.z] });
    } else {
      if (m.s === 'invis') c.invisUntil = t + sk.dur * 1000;
      this.broadcast({ t: 'power', id: c.id, s: m.s, dur: sk.dur });
    }
    c.lastSkill[m.s] = t;
    c[m.s] -= 1;
    this.sendInv(c);
  }

  onPickup(c, m) {
    const pk = this.pickups.get(m.id);
    if (!pk || !c.alive) return;
    if (dist(pk, c.p) > PICKUP_RADIUS + 5) return;
    const def = LOOT[pk.type];
    const give = {};
    for (const [k, v] of Object.entries(def.give)) {
      if (k === 'fuel') give.fuel = v; // fuel lives on the client (it burns every frame)
      else c[k] = Math.min(MAX[k], c[k] + v);
    }
    if (def.weapon) c.weapons.add(def.weapon);
    this.pickups.delete(pk.id);
    this.broadcast({ t: 'taken', id: pk.id, by: c.id });
    c.send({ t: 'give', type: pk.type, ...give });
    this.sendInv(c);
  }

  // ---------------------------------------------------------------- combat
  damage(target, amount, attacker, cause) {
    if (this.phase !== 'playing' || !target.alive || amount <= 0) return;
    if (target.shieldUntil > now()) {
      this.broadcast({ t: 'blocked', id: target.id });
      return;
    }
    const soak = Math.min(target.armor, amount * ARMOR_ABSORB);
    target.armor -= soak;
    target.hp -= amount - soak;
    if (attacker && attacker !== target) attacker.damage += amount;
    target.send({ t: 'hurt', from: attacker?.id ?? 0, dmg: Math.round(amount), cause });
    if (attacker && attacker !== target) attacker.send({ t: 'hit', target: target.id, dmg: Math.round(amount), kill: target.hp <= 0 });
    if (target.hp <= 0) this.kill(target, attacker, cause);
    else this.sendInv(target);
  }

  kill(victim, killer, cause) {
    victim.alive = false;
    victim.hp = 0;
    victim.invisUntil = 0;
    victim.deaths += 1;
    if (killer && killer !== victim) killer.kills += 1;
    const self = !killer || killer === victim;
    // no killer = the weather did it (storm circle, lightning)
    const verb = !killer ? pick(KILL_VERBS[cause] ?? KILL_VERBS.zone)
      : self ? 'meledakkan dirinya sendiri' : pick(KILL_VERBS[cause] ?? KILL_VERBS.blaster);
    this.broadcast({
      t: 'kill', k: self ? 0 : killer.id, kn: self ? '' : killer.name, v: victim.id, vn: victim.name, cause, verb,
      p: [victim.p.x, victim.p.y, victim.p.z], alive: this.aliveCount(),
    });
    this.sendInv(victim);
    // the loser drops a goodie bag
    const drops = ['ammo', pick(['armor', 'fuel', 'egg', 'heal'])];
    const added = drops.map((type, i) => this.addPickup(type, victim.p.x + (i - 0.5) * 3, Math.max(victim.p.y, this.groundAt(victim.p.x, victim.p.z) + 1.5), victim.p.z));
    this.broadcast({ t: 'loot', add: added });
    this.checkEnd();
  }

  aliveCount() {
    let n = 0;
    for (const p of this.players.values()) if (p.alive) n++;
    return n;
  }

  // ---------------------------------------------------------------- loot + spawning
  groundAt(x, z) {
    return Math.max(this.hf.get(x, z), this.world.waterLevel);
  }

  addPickup(type, x, y, z) {
    const pk = { id: this.nextId++, type, x: r2(x), y: r2(y), z: r2(z) };
    this.pickups.set(pk.id, pk);
    return pk;
  }

  // power orbs float a little higher than loot so their beam clears the trees
  powerSpot(cx = 0, cz = 0, r = WORLD_LIMIT * 1.4) {
    const a = rand(0, Math.PI * 2);
    const d = Math.sqrt(Math.random()) * r;
    const x = clampNum(cx + Math.cos(a) * d, -WORLD_LIMIT, WORLD_LIMIT);
    const z = clampNum(cz + Math.sin(a) * d, -WORLD_LIMIT, WORLD_LIMIT);
    return [x, this.groundAt(x, z) + rand(3, 14), z];
  }

  // a new power orb every few seconds, inside the safe circle once there is one
  updatePowerSpawn() {
    const t = now();
    if (t < this.nextPower) return;
    this.nextPower = t + rand(...POWER_SPAWN.every) * 1000;
    let n = 0;
    for (const pk of this.pickups.values()) if (LOOT[pk.type].power) n++;
    if (n >= POWER_SPAWN.max) return;
    const z = this.zone;
    const pk = this.addPickup(pick(POWER_IDS), ...(z ? this.powerSpot(z.cx, z.cz, z.r * 0.9) : this.powerSpot()));
    this.broadcast({ t: 'loot', add: [pk] });
  }

  spawnLoot() {
    this.pickups.clear();
    this.nextPower = now() + rand(...POWER_SPAWN.every) * 1000;
    for (const [type, def] of Object.entries(LOOT)) {
      for (let i = 0; i < def.count; i++) {
        if (def.power) {
          this.addPickup(type, ...this.powerSpot());
          continue;
        }
        const x = rand(-WORLD_LIMIT, WORLD_LIMIT);
        const z = rand(-WORLD_LIMIT, WORLD_LIMIT);
        const g = this.groundAt(x, z);
        // most loot sits near the ground, some floats in the air for flying grabs
        const y = Math.random() < 0.6 ? g + 1.4 : g + rand(8, 28);
        this.addPickup(type, x, y, z);
      }
    }
  }

  spawn(c, anywhere) {
    let x;
    let z;
    if (anywhere || !this.zone) {
      x = rand(-WORLD_LIMIT * 0.8, WORLD_LIMIT * 0.8);
      z = rand(-WORLD_LIMIT * 0.8, WORLD_LIMIT * 0.8);
    } else {
      // drop in on a ring around the storm centre, facing inward
      const a = rand(0, Math.PI * 2);
      const r = rand(0.35, 0.7) * Math.min(this.zone.r, WORLD_LIMIT);
      x = clampNum(this.zone.cx + Math.cos(a) * r, -WORLD_LIMIT, WORLD_LIMIT);
      z = clampNum(this.zone.cz + Math.sin(a) * r, -WORLD_LIMIT, WORLD_LIMIT);
    }
    const cx = this.zone?.cx ?? 0;
    const cz = this.zone?.cz ?? 0;
    const yaw = Math.atan2(-(cx - x), -(cz - z));
    const y = this.groundAt(x, z) + rand(45, 70);
    c.p = { x, y, z };
    c.send({ t: 'spawn', p: [x, y, z], yaw });
  }

  // ---------------------------------------------------------------- round flow
  startRound() {
    this.forced = false;
    this.zone = this.makeZone();
    this.spawnLoot();
    this.eggs = [];
    this.poops = [];
    this.event = null;
    this.bolts = [];
    this.scheduleEvent(true);
    this.roundStartCount = this.players.size;
    for (const p of this.players.values()) {
      p.alive = true;
      p.kills = p.deaths = p.damage = 0;
      this.resetLoadout(p);
    }
    this.setPhase('playing', 0, { players: [...this.players.values()].map((p) => this.pubInfo(p)), pickups: [...this.pickups.values()] });
    for (const p of this.players.values()) {
      this.spawn(p, false);
      this.sendInv(p);
    }
  }

  makeZone() {
    const cx = rand(-60, 60);
    const cz = rand(-60, 60);
    const z = { cx, cz, r: ZONE.startRadius, stage: 0, state: 'wait', t0: now(), from: null, to: null };
    z.to = this.nextCircle(z, ZONE.stages[0].radius);
    return z;
  }

  nextCircle(z, nr) {
    const a = rand(0, Math.PI * 2);
    const d = Math.max(0, z.r - nr) * Math.sqrt(Math.random()) * 0.8;
    return {
      cx: clampNum(z.cx + Math.cos(a) * d, -WORLD_LIMIT + nr * 0.5, WORLD_LIMIT - nr * 0.5),
      cz: clampNum(z.cz + Math.sin(a) * d, -WORLD_LIMIT + nr * 0.5, WORLD_LIMIT - nr * 0.5),
      r: nr,
    };
  }

  updateZone(dt) {
    const z = this.zone;
    if (!z) return;
    const st = ZONE.stages[Math.min(z.stage, ZONE.stages.length - 1)];
    const t = now();
    if (z.stage < ZONE.stages.length) {
      if (z.state === 'wait' && t - z.t0 > st.wait * 1000) {
        z.state = 'shrink';
        z.t0 = t;
        z.from = { cx: z.cx, cz: z.cz, r: z.r };
      } else if (z.state === 'shrink') {
        const k = Math.min(1, (t - z.t0) / (st.shrink * 1000));
        z.cx = z.from.cx + (z.to.cx - z.from.cx) * k;
        z.cz = z.from.cz + (z.to.cz - z.from.cz) * k;
        z.r = z.from.r + (z.to.r - z.from.r) * k;
        if (k >= 1) {
          z.stage += 1;
          z.state = 'wait';
          z.t0 = t;
          if (z.stage < ZONE.stages.length) z.to = this.nextCircle(z, ZONE.stages[z.stage].radius);
        }
      }
    }
    // storm damage once a second
    this.zoneTick += dt;
    if (this.zoneTick >= 1) {
      this.zoneTick -= 1;
      for (const p of this.players.values()) {
        if (p.alive && Math.hypot(p.p.x - z.cx, p.p.z - z.cz) > z.r) this.damage(p, st.dps, null, 'zone');
      }
    }
  }

  zoneInfo() {
    const z = this.zone;
    if (!z) return null;
    const st = ZONE.stages[z.stage];
    const left = st ? Math.max(0, (z.state === 'wait' ? st.wait : st.shrink) - (now() - z.t0) / 1000) : 0;
    const to = z.to ?? z;
    return [r2(z.cx), r2(z.cz), r2(z.r), r2(to.cx), r2(to.cz), r2(to.r), Math.ceil(left), z.state === 'shrink' ? 1 : 0, z.stage];
  }

  // ---------------------------------------------------------------- quick events
  scheduleEvent(first) {
    if (!this.events.length) {
      this.nextEvent = 0; // quick events switched off for this room
      return;
    }
    const [a, b] = first ? EVENTS.first : EVENTS.gap;
    this.nextEvent = now() + (EVENT_DELAY || rand(a, b)) * 1000;
  }

  pickEventKind() {
    if (EVENT_KIND && this.events.includes(EVENT_KIND)) return EVENT_KIND;
    const kinds = this.events;
    let r = Math.random() * kinds.reduce((s, k) => s + EVENTS[k].weight, 0);
    return kinds.find((k) => (r -= EVENTS[k].weight) < 0) ?? kinds[0];
  }

  startEvent(kind) {
    const def = EVENTS[kind];
    const ev = { kind, state: 'warn', at: now() + EVENTS.warn * 1000 };
    if (kind === 'tempest') {
      ev.dir = rand(0, Math.PI * 2);
      ev.wind = rand(def.wind[0], def.wind[1]);
      ev.nextBolt = 0;
    } else if (kind === 'tsunami') {
      ev.dir = rand(0, Math.PI * 2);
      ev.tick = 0;
    } else {
      // somewhere inside the safe circle so it is worth racing to
      const z = this.zone ?? { cx: 0, cz: 0, r: WORLD_LIMIT };
      const a = rand(0, Math.PI * 2);
      const r = Math.sqrt(Math.random()) * Math.min(z.r, WORLD_LIMIT) * 0.6;
      ev.x = clampNum(z.cx + Math.cos(a) * r, -WORLD_LIMIT, WORLD_LIMIT);
      ev.z = clampNum(z.cz + Math.sin(a) * r, -WORLD_LIMIT, WORLD_LIMIT);
    }
    this.event = ev;
    this.broadcast({ t: 'event', ev: this.eventInfo() });
  }

  stopEvent(reschedule = true) {
    if (!this.event) return;
    this.event = null;
    this.bolts = [];
    this.broadcast({ t: 'event', ev: null });
    if (reschedule) this.scheduleEvent(false);
  }

  eventInfo() {
    const ev = this.event;
    if (!ev) return null;
    const info = { kind: ev.kind, state: ev.state, left: r2(Math.max(0, (ev.at - now()) / 1000)) };
    if (ev.kind === 'tempest') Object.assign(info, { dir: r2(ev.dir), wind: r2(ev.wind) });
    else if (ev.kind === 'tsunami') Object.assign(info, { dir: r2(ev.dir) });
    else Object.assign(info, { x: r2(ev.x), z: r2(ev.z) });
    return info;
  }

  updateEvent() {
    const t = now();
    const ev = this.event;
    if (!ev) {
      if (this.nextEvent && t >= this.nextEvent) this.startEvent(this.pickEventKind());
      return;
    }
    if (ev.state === 'warn') {
      if (t < ev.at) return;
      ev.state = 'on';
      ev.start = t;
      ev.at = t + EVENTS[ev.kind].dur * 1000;
      this.broadcast({ t: 'event', ev: this.eventInfo() });
      if (ev.kind === 'lootrain') this.dropLoot(ev);
      return;
    }
    if (ev.kind === 'tempest') this.updateBolts(ev, t);
    if (ev.kind === 'tsunami') this.updateTsunami(ev, t);
    if (t >= ev.at) this.stopEvent();
  }

  // lightning: aimed at where a bird is heading, struck after a visible warning
  updateBolts(ev, t) {
    const def = EVENTS.tempest;
    if (t >= ev.nextBolt) {
      ev.nextBolt = t + rand(def.boltEvery[0], def.boltEvery[1]) * 1000;
      const alive = [...this.players.values()].filter((p) => p.alive);
      if (alive.length) {
        const p = pick(alive);
        const lead = def.boltDelay * rand(0.4, 1);
        const a = rand(0, Math.PI * 2);
        const off = rand(0, 14);
        const x = clampNum(p.p.x + p.v.x * lead + Math.cos(a) * off, -WORLD_LIMIT, WORLD_LIMIT);
        const z = clampNum(p.p.z + p.v.z * lead + Math.sin(a) * off, -WORLD_LIMIT, WORLD_LIMIT);
        const b = { id: this.nextId++, x, z, y: this.groundAt(x, z), at: t + def.boltDelay * 1000 };
        this.bolts.push(b);
        this.broadcast({ t: 'bolt', id: b.id, p: [r2(x), r2(b.y), r2(z)], delay: def.boltDelay });
      }
    }
    this.bolts = this.bolts.filter((b) => {
      if (t < b.at) return true;
      this.broadcast({ t: 'strike', id: b.id, p: [r2(b.x), r2(b.y), r2(b.z)] });
      for (const p of this.players.values()) {
        if (!p.alive) continue;
        const d = Math.hypot(p.p.x - b.x, p.p.z - b.z);
        if (d < def.boltRadius) this.damage(p, def.boltDmg * (1 - 0.5 * (d / def.boltRadius)), null, 'bolt');
      }
      return false;
    });
  }

  // the crest hurts every bird flying (or sitting) too low as it rolls past
  updateTsunami(ev, t) {
    const def = EVENTS.tsunami;
    if (t - ev.tick < def.tick * 1000) return;
    ev.tick = t;
    const front = tsunamiFront((t - ev.start) / 1000);
    const dx = Math.cos(ev.dir);
    const dz = Math.sin(ev.dir);
    for (const p of this.players.values()) {
      if (!p.alive) continue;
      const d = p.p.x * dx + p.p.z * dz - front;
      if (d < def.band[0] || d > def.band[1]) continue;
      if (p.p.y > this.groundAt(p.p.x, p.p.z) + def.height) continue;
      this.damage(p, def.dmg, null, 'tsunami');
    }
  }

  dropLoot(ev) {
    const def = EVENTS.lootrain;
    const types = Object.keys(LOOT).filter((k) => !LOOT[k].power);
    const added = [];
    for (let i = 0; i < def.count; i++) {
      const a = rand(0, Math.PI * 2);
      const r = Math.sqrt(Math.random()) * def.spread;
      const x = clampNum(ev.x + Math.cos(a) * r, -WORLD_LIMIT, WORLD_LIMIT);
      const z = clampNum(ev.z + Math.sin(a) * r, -WORLD_LIMIT, WORLD_LIMIT);
      added.push(this.addPickup(pick(types), x, this.groundAt(x, z) + rand(1.4, 18), z));
    }
    this.broadcast({ t: 'loot', add: added, rain: true });
  }

  checkEnd() {
    if (this.phase !== 'playing') return;
    const alive = [...this.players.values()].filter((p) => p.alive);
    const solo = this.roundStartCount < 2;
    if (alive.length === 0 || (!solo && alive.length <= 1)) this.endRound(alive[0] ?? null);
  }

  endRound(winner) {
    const results = [...this.players.values()]
      .map((p) => ({ id: p.id, name: p.name, kills: p.kills, damage: Math.round(p.damage), alive: p.alive, win: p === winner }))
      .sort((a, b) => b.win - a.win || b.kills - a.kills || b.damage - a.damage);
    // a round played alone (practice) doesn't count as a win
    const counted = this.roundStartCount >= 2;
    for (const p of this.players.values()) {
      this.board.record(p.name, { kills: p.kills, damage: p.damage, deaths: p.deaths, win: counted && p === winner });
    }
    this.zone = null;
    this.stopEvent(false);
    this.nextEvent = 0;
    this.setPhase('ended', PHASE_TIME.ended, { winner: winner ? { id: winner.id, name: winner.name } : null, results, board: this.board.top(10) });
  }

  backToWaiting() {
    this.eggs = [];
    this.poops = [];
    this.spawnLoot();
    for (const p of this.players.values()) {
      p.alive = true;
      this.resetLoadout(p);
    }
    this.setPhase('waiting', 0, { players: [...this.players.values()].map((p) => this.pubInfo(p)), pickups: [...this.pickups.values()] });
    for (const p of this.players.values()) {
      this.spawn(p, true);
      this.sendInv(p);
    }
  }

  // ---------------------------------------------------------------- tick
  tick(dt) {
    const t = now();
    switch (this.phase) {
      case 'waiting':
        if (this.players.size) this.updatePowerSpawn();
        if (this.players.size >= MIN_PLAYERS_AUTO) this.setPhase('countdown', PHASE_TIME.countdown);
        break;
      case 'countdown':
        if (!this.forced && this.players.size < MIN_PLAYERS_AUTO) this.setPhase('waiting');
        else if (t >= this.phaseEnds) this.startRound();
        break;
      case 'playing':
        this.updateZone(dt);
        if (this.phase === 'playing') this.updateEvent();
        if (this.phase === 'playing') this.updatePowerSpawn();
        break;
      case 'ended':
        if (t >= this.phaseEnds) this.backToWaiting();
        break;
      default:
    }
    this.updateEggs(dt);
    this.updatePoops(dt);
    if (this.players.size) this.snapshot();
  }

  updateEggs(dt) {
    const sk = SKILLS.egg;
    const keep = [];
    for (const e of this.eggs) {
      let boom = false;
      for (let s = 0; s < 3 && !boom; s++) {
        const h = dt / 3;
        e.v.y -= sk.gravity * h;
        e.p.x += e.v.x * h;
        e.p.y += e.v.y * h;
        e.p.z += e.v.z * h;
        e.age += h;
        if (e.p.y < this.groundAt(e.p.x, e.p.z) + 0.3 || e.age > sk.fuse) boom = true;
        for (const p of this.players.values()) {
          if (p.alive && p.id !== e.by && dist(p.p, e.p) < HIT_RADIUS + 0.6) boom = true;
        }
      }
      if (!boom) {
        keep.push(e);
        continue;
      }
      const owner = this.players.get(e.by);
      this.broadcast({ t: 'boom', id: e.id, p: [r2(e.p.x), r2(e.p.y), r2(e.p.z)], by: e.by });
      for (const p of this.players.values()) {
        if (!p.alive) continue;
        const d = dist(p.p, e.p);
        if (d > sk.radius) continue;
        const k = Math.pow(1 - d / sk.radius, 0.6);
        this.damage(p, sk.dmg * k * (p === owner ? 0.4 : 1), owner ?? null, 'egg');
      }
    }
    this.eggs = keep;
  }

  // a poop bomb splats every bird near where it lands, except the one who dropped it
  updatePoops(dt) {
    const sk = POWERS.poop;
    const t = now();
    const keep = [];
    for (const e of this.poops) {
      let boom = false;
      for (let s = 0; s < 3 && !boom; s++) {
        const h = dt / 3;
        e.v.y -= sk.gravity * h;
        e.p.x += e.v.x * h;
        e.p.y += e.v.y * h;
        e.p.z += e.v.z * h;
        e.age += h;
        if (e.p.y < this.groundAt(e.p.x, e.p.z) + 0.3 || e.age > sk.fuse) boom = true;
        for (const p of this.players.values()) {
          if (p.alive && p.id !== e.by && dist(p.p, e.p) < HIT_RADIUS + 2) boom = true;
        }
      }
      if (!boom) {
        keep.push(e);
        continue;
      }
      const hit = [];
      for (const p of this.players.values()) {
        if (!p.alive || p.id === e.by || dist(p.p, e.p) > sk.radius) continue;
        if (p.shieldUntil > t) {
          this.broadcast({ t: 'blocked', id: p.id });
          continue;
        }
        hit.push(p.id);
        p.send({ t: 'splat', by: e.by, dur: sk.dur });
      }
      this.broadcast({ t: 'plop', id: e.id, p: [r2(e.p.x), r2(e.p.y), r2(e.p.z)], by: e.by, hit });
    }
    this.poops = keep;
  }

  snapshot() {
    const ps = [];
    const t = now();
    for (const p of this.players.values()) {
      let f = p.flags;
      if (p.alive) f |= FLAG.alive;
      if (p.shieldUntil > t) f |= FLAG.shield;
      if (p.invisUntil > t) f |= FLAG.invis;
      ps.push([p.id, r2(p.p.x), r2(p.p.y), r2(p.p.z), r2(p.yaw), r2(p.pitch), r2(p.roll), f, Math.ceil(p.hp), Math.ceil(p.armor), p.wIdx, p.kills]);
      p.flags &= ~FLAG.firing;
    }
    this.broadcast({ t: 'snap', ts: Math.round(t), ps, z: this.zoneInfo(), left: Math.ceil(this.phaseLeft()), alive: this.aliveCount() });
  }
}
