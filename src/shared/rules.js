// Battle royale rules shared by the browser and the Node server (no imports, plain data).

export const TICK_HZ = 20;
export const MAX_PLAYERS = 16;
export const BIRD_SCALE = 2.8; // birds are scaled up in battle so they can be seen (and hit)
export const HIT_RADIUS = 2.0; // generous hit sphere around a bird, in metres
export const MIN_PLAYERS_AUTO = 2; // a round counts down on its own once this many birds are in

// Comically oversized guns. rate = shots per second, ammo = rounds used per shot.
export const WEAPONS = {
  blaster: { slot: 1, name: 'Pelontar Biji', dmg: 7, rate: 9, pellets: 1, spread: 0.012, range: 230, ammo: 1, recoil: 0.5, kick: 0.04 },
  shotgun: { slot: 2, name: 'Sapu Jagat', dmg: 8, rate: 1.3, pellets: 9, spread: 0.075, range: 95, ammo: 3, recoil: 9, kick: 0.35 },
  sniper: { slot: 3, name: 'Penusuk Langit', dmg: 78, rate: 0.85, pellets: 1, spread: 0, range: 650, ammo: 5, recoil: 6, kick: 0.25 },
  minigun: { slot: 4, name: 'Gergaji Hujan', dmg: 5, rate: 22, pellets: 1, spread: 0.035, range: 190, ammo: 1, recoil: 0.25, kick: 0.02 },
};
export const WEAPON_IDS = Object.keys(WEAPONS);

export const MAX = { hp: 100, armor: 100, ammo: 1500, fuel: 100, egg: 6, shield: 3, heal: 3, invis: 9, smoke: 9, hawk: 9, poop: 9 };
export const START = { hp: 100, armor: 0, ammo: 400, fuel: 100, egg: 1, shield: 0, heal: 0, invis: 0, smoke: 0, hawk: 0, poop: 0, weapons: ['blaster'] };
export const ARMOR_ABSORB = 0.7; // share of damage soaked up by armor while it lasts

// Skills on Q / E / R
export const SKILLS = {
  egg: { key: 'KeyG', name: 'Telur Bom', cooldown: 1.0, speed: 34, gravity: 22, fuse: 3.5, radius: 10, dmg: 75 },
  shield: { key: 'KeyE', name: 'Perisai Gelembung', cooldown: 1.0, duration: 4.5 },
  heal: { key: 'KeyR', name: 'Cacing Sehat', cooldown: 1.0, amount: 55 },
};

// Power skills on 5–8: picked up from glowing orbs, they stack, each has its own 15 s cooldown
export const POWERS = {
  invis: { key: 'Digit5', name: 'Invisible', color: 0xb06bff, cooldown: 15, dur: 5 },
  smoke: { key: 'Digit6', name: 'Kabut Asap', color: 0xe8eef2, cooldown: 15, dur: 6, cloud: 11, life: 10 },
  hawk: { key: 'Digit7', name: 'Mata Elang', color: 0xffb020, cooldown: 15, dur: 5 },
  poop: { key: 'Digit8', name: 'Berak', color: 0x9a6a3a, cooldown: 15, dur: 10, speed: 36, gravity: 20, fuse: 3, radius: 8 },
};
export const POWER_IDS = Object.keys(POWERS);
// orbs keep popping up during a round, up to `max` on the map at once
export const POWER_SPAWN = { every: [10, 18], max: 14 };

// Loot: what each pickup gives, and how many of each are scattered per round
export const LOOT = {
  ammo: { name: 'Peti Amunisi', give: { ammo: 300 }, count: 45 },
  armor: { name: 'Helm Baja', give: { armor: 50 }, count: 22 },
  fuel: { name: 'Jeriken Nitro', give: { fuel: 60 }, count: 26 },
  egg: { name: 'Telur Bom', give: { egg: 2 }, count: 20 },
  shield: { name: 'Perisai Gelembung', give: { shield: 1 }, count: 10 },
  heal: { name: 'Cacing Sehat', give: { heal: 1 }, count: 24 },
  shotgun: { name: 'Sapu Jagat', weapon: 'shotgun', give: { ammo: 60 }, count: 10 },
  sniper: { name: 'Penusuk Langit', weapon: 'sniper', give: { ammo: 40 }, count: 7 },
  minigun: { name: 'Gergaji Hujan', weapon: 'minigun', give: { ammo: 250 }, count: 7 },
  // power orbs: drawn with a light beam and icon instead of a crate
  invis: { name: 'Invisible', power: true, give: { invis: 1 }, count: 2 },
  smoke: { name: 'Kabut Asap', power: true, give: { smoke: 1 }, count: 2 },
  hawk: { name: 'Mata Elang', power: true, give: { hawk: 1 }, count: 2 },
  poop: { name: 'Berak', power: true, give: { poop: 1 }, count: 2 },
};
export const PICKUP_RADIUS = 4.2;

// Storm circle: wait, then shrink over `shrink` seconds to `radius`. dps hurts birds outside it.
export const ZONE = {
  startRadius: 430,
  stages: [
    { wait: 50, shrink: 30, radius: 250, dps: 3 },
    { wait: 35, shrink: 30, radius: 150, dps: 5 },
    { wait: 30, shrink: 25, radius: 80, dps: 8 },
    { wait: 25, shrink: 25, radius: 35, dps: 12 },
    { wait: 20, shrink: 20, radius: 0, dps: 20 },
  ],
};

// Quick events during a round: announced `warn` seconds ahead, then run for `dur` seconds.
// tempest = wind + turbulence + lightning bolts aimed near birds; lootrain = a pile of loot drops at one spot.
export const EVENTS = {
  first: [25, 40], // seconds into the round before the first event
  gap: [28, 50], // quiet time between events
  warn: 6,
  tempest: { name: 'Badai Hebat', weight: 3, dur: 26, wind: [10, 16], boltEvery: [1.0, 2.2], boltDelay: 1.5, boltRadius: 9, boltDmg: 25 },
  lootrain: { name: 'Hujan Loot', weight: 1, dur: 8, count: 16, spread: 40 },
  // a wall of water rolls across the whole map; anything below `height` m above the ground at the crest gets hurt
  tsunami: { name: 'Tsunami', weight: 2, dur: 36, travel: 480, height: 34, band: [-48, 8], dmg: 8, tick: 0.25 },
};
export const EVENT_KINDS = ['tempest', 'lootrain', 'tsunami'];

// where the tsunami crest is (metres along its travel direction) `t` seconds after it starts
export const tsunamiFront = (t) => -EVENTS.tsunami.travel + (2 * EVENTS.tsunami.travel * t) / EVENTS.tsunami.dur;

// Room chat: at most `burst` lines per `per` seconds, `max` characters each
export const CHAT = { max: 120, burst: 4, per: 6 };

export const PHASE_TIME = { countdown: 15, quickStart: 4, ended: 12 };
export const WORLD_LIMIT = 330; // loot and spawn stay inside this square (flight is clamped at 360)

// Funny kill-feed verbs: "{killer} {verb} {victim}"
export const KILL_VERBS = {
  blaster: ['menembaki biji ke', 'memborbardir', 'membuat bolong'],
  shotgun: ['menyapu bersih', 'meledakkan bulu', 'mencabuti bulu'],
  sniper: ['menusuk dari jauh', 'meng-headshot', 'mengintip lalu menembak'],
  minigun: ['menggergaji', 'menghujani', 'mencincang'],
  egg: ['menggoreng', 'membuat dadar', 'meledakkan telur di muka'],
  zone: ['tersambar badai', 'kalah sama badai', 'lupa lari dari badai'],
  bolt: ['jadi sate petir', 'kesetrum sampai bulunya berdiri', 'dipanggang petir'],
  tsunami: ['tersapu tsunami', 'ikut berselancar sampai tamat', 'lupa belajar berenang'],
};

export const TAUNTS = ['KWAAAK!', 'Cuit cuit, sini lawan!', 'Bulu kamu kurang tebal!', 'Ayam goreng siapa ini?', 'Pew pew pew!', 'Aku elang, kamu ayam!'];

export const PLAYER_COLORS = [0xd8231a, 0x1f7ae0, 0x2eaf3c, 0xf2b705, 0x9b3fd1, 0xff6f1f, 0x15b7b0, 0xe83e8c,
  0x6d4c41, 0x7cb342, 0x3949ab, 0xc0ca33, 0x00897b, 0xf4511e, 0x8e24aa, 0x546e7a];

// flags packed into one number in snapshots
export const FLAG = { alive: 1, boost: 2, ground: 4, shield: 8, flap: 16, firing: 32, invis: 64 };

export const clampNum = (v, a, b) => Math.min(b, Math.max(a, v));
