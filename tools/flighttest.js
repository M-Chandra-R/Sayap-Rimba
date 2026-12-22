// Injected into the page by shot.mjs --eval: scripted inputs, logs the bird state per phase.
const b = g.bird;
const none = { flap: false, brake: false, turn: 0, pitch: 0, lift: false, dive: false, descend: false, mdx: 0, mdy: 0, mouse: false };
const phases = [
  ['glide', 1500, {}],
  ['flap', 2000, { flap: true }],
  ['climb', 1500, { flap: true, pitch: 1 }],
  ['dive', 2000, { dive: true }],
  ['turnR', 1500, { flap: true, turn: 1 }],
  ['brake', 2500, { brake: true, pitch: -0.3 }],
  ['sink', 4000, { descend: true }],
  ['walk', 1500, { flap: true }],
  ['takeoff', 1500, { lift: true }],
  ['groundDive', 3000, { dive: true }],
];
b.infinite = false;
setPose(-120, 40, 120, 0.8, 0);
b.speed = 15;
let i = 0;
let t0 = performance.now();
let current = phases[0];
const log = [];
b.readInput = () => ({ ...none, ...current[2] });
const iv = setInterval(() => {
  const el = performance.now() - t0;
  if (el > current[1]) {
    log.push(`${current[0]}: mode=${b.mode} spd=${b.speed.toFixed(1)} y=${b.pos.y.toFixed(1)} alt=${b.altitude.toFixed(1)} pitch=${b.pitch.toFixed(2)} yaw=${b.yaw.toFixed(2)} st=${b.stamina.toFixed(0)} nan=${Number.isNaN(b.pos.x)}`);
    i++;
    if (i >= phases.length) {
      clearInterval(iv);
      console.warn(log.join('\n'));
      return;
    }
    current = phases[i];
    t0 = performance.now();
  }
}, 50);
