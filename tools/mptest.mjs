// Two real browser clients in one room: join, start a round, fly near each other, shoot, screenshot.
// usage: node tools/mptest.mjs [base=http://localhost:7777]
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';

const base = process.argv[2] ?? 'http://localhost:7777';
const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
fs.mkdirSync('shots', { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// one browser per client: background tabs stop requestAnimationFrame, so a shared browser would freeze one player
const browsers = [];
const browser = { close: () => Promise.all(browsers.map((b) => b.close())) };

async function client(name) {
  const br = await puppeteer.launch({
    executablePath: chrome,
    headless: 'new',
    args: ['--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=d3d11', '--enable-unsafe-swiftshader', '--window-size=1280,720'],
    defaultViewport: { width: 1280, height: 720 },
  });
  browsers.push(br);
  const page = (await br.pages())[0] ?? await br.newPage();
  const logs = [];
  page.on('console', (m) => {
    if (['error', 'warning', 'warn'].includes(m.type())) logs.push(`[${name} ${m.type()}] ${m.text()}`);
  });
  page.on('pageerror', (e) => logs.push(`[${name} pageerror] ${e.message}`));
  await page.goto(`${base}/?debug&q=low&auto=br&name=${name}&room=r1`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction('window.__game?.battle?.active === true', { timeout: 120000 });
  return { page, logs, name };
}

const state = (c) => c.page.evaluate(() => {
  const b = window.__game.battle;
  return {
    phase: b.phase, alive: b.alive, me: b.me, host: b.hostId, inv: b.inv, weapon: b.weapon, kills: b.myKills,
    remotes: [...b.remotes.values()].map((r) => ({ name: r.name, alive: r.alive, hp: r.hp, visible: r.root.visible, pos: r.pos.toArray().map(Math.round) })),
    loot: b.lootField.items.size, zone: b.zone, feed: document.getElementById('br-feed').innerText,
    hudVisible: !document.getElementById('br-hud').classList.contains('hidden'),
  };
});

const A = await client('Elang');
const B = await client('Pipit');
console.log('joined both');
await sleep(1500);
console.log('A', JSON.stringify(await state(A)));

// host (first in) starts the round right away
await A.page.evaluate(() => window.__game.battle.net.send({ t: 'start' }));
try {
  await A.page.waitForFunction('window.__game.battle.phase === "playing"', { timeout: 30000 });
} catch (e) {
  console.log('A', JSON.stringify(await state(A)));
  console.log('B', JSON.stringify(await state(B)));
  for (const l of [...A.logs, ...B.logs].slice(0, 30)) console.log(l);
  await browser.close();
  process.exit(1);
}
await sleep(800);
console.log('round started');

// park B 22 m in front of A and look at each other; freeze both birds' physics so they stay put
const place = async (c, x, y, z, yaw) => c.page.evaluate((x, y, z, yaw) => {
  const g = window.__game;
  g.bird.updateFlight = () => {};
  g.setPose(x, y, z, yaw, 0);
  g.bird.speed = 0;
}, x, y, z, yaw);
const ground = await A.page.evaluate(() => window.__game.hf.get(20, 40));
const y = ground + 30;
await place(A, 20, y, 40, 0); // facing -Z
await sleep(600);
// put B right on A's crosshair, 30 m out
const aim = await A.page.evaluate(() => {
  const cam = window.__game.camera;
  const d = cam.getWorldDirection(new window.__game.THREE.Vector3());
  return cam.position.clone().addScaledVector(d, 30).toArray();
});
await place(B, aim[0], aim[1], aim[2], Math.PI);
await sleep(1200);
const camInfo = (c) => c.page.evaluate(() => {
  const g = window.__game;
  return { mode: g.bird.cameraMode, visible: g.bird.model.visible, scale: g.bird.model.scale.x, bird: g.bird.pos.toArray().map(Math.round), cam: g.camera.position.toArray().map(Math.round), inScene: !!g.bird.model.parent };
});
console.log('A cam', JSON.stringify(await camInfo(A)));
console.log('B cam', JSON.stringify(await camInfo(B)));
await A.page.screenshot({ path: 'shots/mp_a_before.png' });

// A fires the blaster for ~1.5 s through the real input path
await A.page.evaluate(() => window.__game.battle.input.buttons.add(0));
await sleep(700);
await A.page.screenshot({ path: 'shots/mp_a_firing.png' });
await B.page.screenshot({ path: 'shots/mp_b_hit.png' });
await sleep(900);
await A.page.evaluate(() => window.__game.battle.input.buttons.delete(0));
console.log('A after firing', JSON.stringify(await state(A)));
console.log('B after being shot', JSON.stringify(await state(B)));

// B throws an egg at A, uses nitro, taunts
await B.page.evaluate(() => {
  const g = window.__game;
  g.battle.input.pressed.add('KeyQ');
  g.battle.input.pressed.add('KeyG');
  g.battle.input.keys.add('ShiftLeft');
});
await sleep(400);
await B.page.screenshot({ path: 'shots/mp_b_egg.png' });
await sleep(1600);
await A.page.screenshot({ path: 'shots/mp_a_boom.png' });
await B.page.evaluate(() => window.__game.battle.input.keys.delete('ShiftLeft'));

// keep shooting until someone falls, then grab the end/spectate screens
await A.page.evaluate(() => window.__game.battle.input.buttons.add(0));
await sleep(3500);
await A.page.evaluate(() => window.__game.battle.input.buttons.delete(0));
await sleep(500);
await A.page.screenshot({ path: 'shots/mp_a_end.png' });
await B.page.screenshot({ path: 'shots/mp_b_dead.png' });
console.log('A end', JSON.stringify(await state(A)));
console.log('B end', JSON.stringify(await state(B)));

// Tab scoreboard
await A.page.evaluate(() => window.__game.battle.input.keys.add('Tab'));
await sleep(200);
await A.page.screenshot({ path: 'shots/mp_a_tab.png' });

for (const l of [...A.logs, ...B.logs].slice(0, 30)) console.log(l);
await browser.close();
