import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { Input } from './input.js';
import { Heightfield } from './heightfield.js';
import { createTerrainMaterial, CanopyMap, chunkTerrain } from './terrain.js';
import { LAYER } from './culling.js';
import { Vegetation } from './vegetation.js';
import { WaterSystem } from './water.js';
import { SkySystem } from './sky.js';
import { foliageUniforms, patchFoliage } from './foliage.js';
import { ParticlePool, Ambient } from './particles.js';
import { Bird } from './bird.js';
import { Adventure } from './adventure.js';
import { HUD } from './hud.js';
import { AudioEngine } from './audio.js';
import { Post } from './post.js';
import { Battle } from './battle.js';
import { TouchControls, touchWanted, gyroAvailable } from './touch.js';
import { HudLayout, HudEditor } from './hudedit.js';
import { renderProfile, Resolution } from './perf.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const isTouch = touchWanted();
// phones start on low quality unless the player picked something
const quality = params.get('q') || localStorage.getItem('sayap-quality') || (isTouch ? 'low' : 'medium');
$('opt-quality').value = quality;
const prof = renderProfile(quality, isTouch);
// render resolution: phones adapt to their fps, desktops start at full size
const resMode = params.get('res') || localStorage.getItem('sayap-res') || (isTouch ? 'auto' : '100');
$('opt-invert').checked = localStorage.getItem('sayap-invert') === '1';
$('opt-sound').checked = localStorage.getItem('sayap-sound') !== '0';

// ------------------------------------------------------------------ renderer
// on high quality MSAA happens on the composer's render target instead of the canvas
const renderer = new THREE.WebGLRenderer({ antialias: prof.msaa, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, prof.pixelRatio));
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
$('app').appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(72, innerWidth / innerHeight, 0.05, 2500);
camera.layers.enable(LAYER.MAIN_ONLY); // the water's mirror camera keeps the default layer only
const post = new Post(renderer, scene, camera, quality);
const resolution = new Resolution(renderer, prof.pixelRatio, () => {
  renderer.setSize(innerWidth, innerHeight);
  post.setSize(innerWidth, innerHeight);
});
resolution.set(resMode);
for (const id of ['opt-res', 'pause-res']) $(id).value = resolution.mode;
const input = new Input(renderer.domElement);
const audio = new AudioEngine();
audio.setEnabled($('opt-sound').checked);
const touch = isTouch ? new TouchControls(input, { onChat: () => G?.battle.active && !G.battle.chat.open && G.battle.openChat() }) : null;
const hudLayout = touch ? new HudLayout(touch) : null;
const hudEditor = touch ? new HudEditor(hudLayout) : null;

// look settings: the same inputs sit in the options and in the pause menu (data-ctl), kept in sync
const CONTROL_DEFAULTS = { sens: 1, scopeSens: 1, gyro: 'off', gyroSens: 1 };
const controls = { ...CONTROL_DEFAULTS };
try {
  Object.assign(controls, JSON.parse(localStorage.getItem('sayap-controls')));
} catch { /* keep the defaults */ }

function applyControls() {
  input.sens = controls.sens;
  touch?.setGyro(controls.gyro, controls.gyroSens);
  for (const el of document.querySelectorAll('[data-ctl]')) el.value = controls[el.dataset.ctl];
  for (const el of document.querySelectorAll('output[data-for]')) el.textContent = `${Math.round(controls[el.dataset.for] * 100)}%`;
}

for (const el of document.querySelectorAll('[data-ctl]')) {
  el.addEventListener('input', () => {
    const key = el.dataset.ctl;
    controls[key] = el.type === 'range' ? +el.value : el.value;
    localStorage.setItem('sayap-controls', JSON.stringify(controls));
    applyControls();
    if (G) G.bird.scopeSens = controls.scopeSens; // the world is built later than this setup
    if (key === 'gyro') touch?.requestGyro(); // still inside the tap, which iOS needs for the permission
  });
}
// phones only give motion sensors to HTTPS pages; point at the nginx HTTPS port
if (touch && !gyroAvailable()) {
  const url = `https://${location.hostname}:5443${location.pathname}`;
  for (const el of document.querySelectorAll('[data-ctl="gyro"]')) el.disabled = true;
  for (const el of document.querySelectorAll('.gyro-note')) {
    el.innerHTML = `Giro hanya bisa dipakai lewat HTTPS: buka <a href="${url}">${url}</a>`;
    el.classList.remove('hidden');
  }
}
applyControls();

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  post.setSize(innerWidth, innerHeight);
});

// ------------------------------------------------------------------ loading
const manager = new THREE.LoadingManager();
manager.onProgress = (_url, loaded, total) => {
  const pct = Math.round((loaded / total) * 100);
  $('load-fill').style.width = `${pct}%`;
  $('load-text').textContent = `${pct}%`;
};
const gltfLoader = new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder);
const texLoader = new THREE.TextureLoader(manager);
const fileLoader = new THREE.FileLoader(manager);

const loadGLB = (url) => new Promise((res, rej) => gltfLoader.load(url, res, undefined, rej));
const loadTex = (url) => new Promise((res, rej) => texLoader.load(url, res, undefined, rej));
const loadFile = (url, type) => new Promise((res, rej) => {
  fileLoader.setResponseType(type);
  fileLoader.load(url, res, undefined, rej);
});

const A = '/assets/';
const T = '/textures/';

// production builds ship a manifest of compressed and lite files (tools/optimize-assets.mjs); dev serves the originals
async function loadManifest() {
  try {
    const res = await fetch(A + 'manifest.json', { cache: 'no-cache' });
    const m = res.ok ? await res.json() : null;
    return m?.[prof.liteAssets ? 'lite' : 'full'] ?? {};
  } catch {
    return {};
  }
}

async function loadAll() {
  const files = await loadManifest();
  const url = (dir, f) => files[f] ?? dir + f;
  const [terrain, flora, rocks, lods, bird, items, weapons, heightBuf, worldText, ...tex] = await Promise.all([
    ...['terrain.glb', 'flora.glb', 'rocks.glb', 'lods.glb', 'bird.glb', 'items.glb', 'weapons.glb'].map((f) => loadGLB(url(A, f))),
    loadFile(A + 'terrain_height.bin', 'arraybuffer'), loadFile(A + 'world.json', 'text'),
    ...['ground_litter_col.jpg', 'ground_litter_nrm.jpg', 'ground_moss_col.jpg', 'ground_moss_nrm.jpg',
      'rock_col.jpg', 'rock_nrm.jpg', 'ground_mud_col.png', 'ground_mud_nrm.jpg', 'water_nrm.jpg'].map((f) => loadTex(url(T, f))),
  ]);
  const [litter, litterN, moss, mossN, rock, rockN, mud, mudN, waterN] = tex;
  return { terrain, flora, rocks, lods, bird, items, weapons, heightBuf, world: JSON.parse(worldText), tex: { litter, litterN, moss, mossN, rock, rockN, mud, mudN }, waterN };
}

// ------------------------------------------------------------------ world
let G = null; // game world, built once assets arrive

function buildWorld(assets) {
  const { world } = assets;
  const hf = new Heightfield(assets.heightBuf, world);
  const sky = new SkySystem(renderer, scene, prof);

  const canopy = new CanopyMap(world.size);
  const veg = new Vegetation(scene, hf, canopy, prof, world.plateauWater);
  veg.setStream([...world.stream, world.waterfall.top]);
  veg.build(assets.flora.scene, assets.rocks.scene, assets.lods.scene);
  const canopyTex = canopy.finish();

  const terrainSrc = assets.terrain.scene.getObjectByName('terrain');
  terrainSrc.material = createTerrainMaterial(assets.tex, canopyTex, hf.half, renderer.capabilities.getMaxAnisotropy(), prof.terrainLite);
  terrainSrc.material.userData.uniforms.uPlateauWater.value = world.plateauWater;
  terrainSrc.receiveShadow = true;
  terrainSrc.castShadow = true;
  const terrainMesh = chunkTerrain(terrainSrc, hf.half);
  scene.add(terrainMesh);

  // the sky shader (clouds) only runs where nothing else covered the pixel
  sky.sky.renderOrder = 2;
  sky.sky.material.depthTest = true;

  const water = new WaterSystem(scene, hf, world, assets.waterN, prof.water, sky.lightDir);

  const fx = {
    splash: new ParticlePool(scene, 160),
    leaves: new ParticlePool(scene, 120, { kind: 'leaf' }),
    sparkle: new ParticlePool(scene, 300, { additive: true }),
  };
  const ambient = new Ambient(scene, prof.ambient);

  const birdModel = assets.bird.scene.getObjectByName('bird');
  const bird = new Bird({ scene, model: birdModel, camera, hf, world, veg, fx, audio });
  bird.invertY = $('opt-invert').checked;
  bird.scopeSens = controls.scopeSens;
  // pristine copy (scale 1, rest wings) for the other players' birds
  const birdTemplate = birdModel.clone(true);
  bird.setCameraMode('first');

  const adventure = new Adventure({ scene, items: assets.items.scene, world, hf, veg, fx, audio });
  const hud = new HUD(hf, world);

  scene.add(camera); // the first-person gun viewmodel hangs off the camera
  const battle = new Battle({ scene, camera, bird, hf, world, fx, audio, hud, input, sky, weaponsScene: assets.weapons.scene, birdTemplate });
  wireBattle(battle);

  G = { hf, sky, veg, water, fx, ambient, bird, adventure, hud, world, terrainMesh, battle };
  // dev hook used by tools/shot.mjs
  if (import.meta.env.DEV || params.has('debug')) window.__game = { ...G, camera, renderer, scene, start, setPose, THREE, patchFoliage, post, resolution, prof, input };
}

// ------------------------------------------------------------------ battle royale flow
// menu -> username -> server list (lobby) -> match; the Battle object owns the network side
function wireBattle(battle) {
  battle.onLobby = () => {
    state = 'lobby';
    input.enabled = false;
    input.releaseLock();
    G.hud.show(false);
    setScreen('lobby');
    $('lobby-error').textContent = '';
    const room = params.get('room');
    if (params.get('auto') === 'br' && room && !battle.autoJoined) {
      battle.autoJoined = true;
      battle.net.send({ t: 'join', id: room });
    }
  };
  battle.onEnter = () => {
    mode = 'br';
    audio.start();
    G.adventure.setActive(false);
    G.bird.infiniteFuel = false;
    G.bird.speedMul = 1;
    G.hud.setMode('br');
    G.hud.show(true);
    G.hud.overlay = (g, toMap, ppm) => battle.drawMapOverlay(g, toMap, ppm);
    setScreen(null);
    state = 'playing';
    input.enabled = true;
  };
  battle.onExit = () => toMenu();
  battle.onDisconnect = (msg) => {
    if (mode === 'br') leaveBattleUi();
    state = 'lobby';
    setScreen('mp-login');
    $('mp-error').textContent = msg;
  };
}

function leaveBattleUi() {
  mode = 'none';
  G.hud.overlay = null;
  G.hud.show(false);
  input.enabled = false;
  input.releaseLock();
}

function openBattle() {
  state = 'lobby';
  if (G.battle.net?.connected) {
    G.battle.net.send({ t: 'rooms' });
    setScreen('lobby');
  } else {
    $('mp-error').textContent = '';
    setScreen('mp-login');
    $('mp-name').focus();
  }
}

// ------------------------------------------------------------------ state
let state = 'loading'; // loading | menu | lobby | playing | paused | won
let mode = 'adventure'; // adventure | free | br
let menuT = 0;
let photo = false;
let boundsCooldown = 0;
let firstLanding = true;

function setScreen(id) {
  for (const s of ['loading', 'menu', 'mp-login', 'lobby', 'pause', 'win']) $(s).classList.toggle('hidden', s !== id);
}

function start(m) {
  if (m === 'br') return openBattle();
  if (G.battle.active) G.battle.leaveRoom();
  mode = m;
  audio.start();
  const { bird, adventure, hud } = G;
  bird.reset();
  bird.infinite = m === 'free';
  bird.infiniteFuel = m === 'free';
  bird.speedMul = 1;
  hud.overlay = null;
  adventure.reset();
  adventure.setActive(m === 'adventure');
  hud.setMode(m);
  document.body.classList.toggle('mode-free', m === 'free');
  hud.show(true);
  setScreen(null);
  state = 'playing';
  input.enabled = true;
  hud.toast(m === 'adventure' ? 'Temukan 12 bulu emas di hutan' : `Jelajah bebas — ${isTouch ? 'ketuk Waktu' : 'tekan T'} untuk ganti waktu`, 3.5);
}

function pause(on) {
  if (state !== 'playing' && state !== 'paused') return;
  state = on ? 'paused' : 'playing';
  setScreen(on ? 'pause' : null);
  const br = mode === 'br';
  $('btn-switch').classList.toggle('hidden', br);
  $('btn-leave').classList.toggle('hidden', !br);
  $('pause-br-note').classList.toggle('hidden', !br);
  input.enabled = !on;
  if (on) input.releaseLock();
}

function toMenu() {
  if (mode === 'br') {
    G.battle.disconnect();
    leaveBattleUi();
  }
  state = 'menu';
  input.enabled = false;
  input.releaseLock();
  G.hud.show(false);
  G.adventure.setActive(false);
  setScreen('menu');
}

// back from a match to the server list, staying connected
function toLobby() {
  G.battle.leaveRoom();
  leaveBattleUi();
  state = 'lobby';
  setScreen('lobby');
}

function setPose(x, y, z, yaw = 0, pitch = 0) {
  G.bird.pos.set(x, y, z);
  G.bird.yaw = yaw;
  G.bird.pitch = pitch;
  G.bird.camPos.set(x, y, z);
}

// ------------------------------------------------------------------ UI wiring
// the BR card opens the username / server list screens instead of starting right away
document.querySelectorAll('.mode').forEach((b) => b.addEventListener('click', () => {
  if (G) start(b.dataset.mode);
}));
$('opt-quality').addEventListener('change', (e) => {
  localStorage.setItem('sayap-quality', e.target.value);
  location.search = `?q=${e.target.value}`;
});
// the same setting lives in the options and in the pause menu, applied live
for (const id of ['opt-res', 'pause-res']) {
  $(id).addEventListener('change', (e) => {
    localStorage.setItem('sayap-res', e.target.value);
    resolution.set(e.target.value);
    for (const other of ['opt-res', 'pause-res']) $(other).value = resolution.mode;
  });
}
$('opt-invert').addEventListener('change', (e) => {
  localStorage.setItem('sayap-invert', e.target.checked ? '1' : '0');
  if (G) G.bird.invertY = e.target.checked;
});
$('opt-sound').addEventListener('change', (e) => {
  localStorage.setItem('sayap-sound', e.target.checked ? '1' : '0');
  audio.setEnabled(e.target.checked);
});
$('btn-resume').addEventListener('click', () => pause(false));
// the layout editor runs over the paused game and returns to the pause menu
$('btn-hud-edit').addEventListener('click', () => {
  setScreen(null);
  hudEditor.open(() => {
    if (state === 'paused') setScreen('pause');
  });
});
$('btn-menu').addEventListener('click', toMenu);
$('btn-leave').addEventListener('click', toLobby);
$('btn-switch').addEventListener('click', () => start(mode === 'adventure' ? 'free' : 'adventure'));
$('btn-free').addEventListener('click', () => {
  const p = G.bird.pos.clone();
  const yaw = G.bird.yaw;
  start('free');
  setPose(p.x, p.y + 2, p.z, yaw, 0);
});
$('btn-again').addEventListener('click', () => start('adventure'));
document.addEventListener('pointerlockchange', () => {
  // the battle chat and death dialog free the cursor on purpose; that is not a pause
  const wanted = G?.battle.wantsCursor;
  if (!document.pointerLockElement && state === 'playing' && input.wasLocked && !wanted) pause(true);
  input.wasLocked = !!document.pointerLockElement;
});

const events = {
  toast: (msg) => G.hud.toast(msg),
  win: (t) => {
    state = 'won';
    input.enabled = false;
    input.releaseLock();
    const m = Math.floor(t / 60);
    const s = Math.floor(t % 60).toString().padStart(2, '0');
    $('win-text').textContent = `Kamu mengumpulkan ${G.adventure.total} bulu emas dan kembali ke sarang dalam ${m}:${s}.`;
    setScreen('win');
  },
};

function hotkeys() {
  const { bird, sky, hud } = G;
  if (input.hit('Escape')) return pause(true);
  if (input.hit('KeyV')) {
    bird.setCameraMode(bird.cameraMode === 'first' ? 'third' : 'first');
    hud.toast(bird.cameraMode === 'first' ? 'Kamera orang pertama' : 'Kamera orang ketiga', 1.5);
  }
  if (input.hit('KeyM')) hud.toggleMap();
  if (input.hit('KeyH')) $('help').classList.toggle('hidden');
  if (input.hit('KeyP')) {
    photo = !photo;
    document.body.classList.toggle('photo', photo);
  }
  // time of day and reset are solo-only (everyone shares one world in battle; R heals there)
  if (mode === 'br') return;
  if (input.hit('KeyT')) hud.toast(`Waktu: ${sky.next()}`, 1.8);
  if (input.hit('KeyR')) {
    bird.reset();
    hud.toast('Kembali ke titik awal', 1.5);
  }
  if (mode === 'free') {
    if (input.hit('BracketRight')) bird.speedMul = Math.min(3, +(bird.speedMul + 0.25).toFixed(2));
    if (input.hit('BracketLeft')) bird.speedMul = Math.max(0.5, +(bird.speedMul - 0.25).toFixed(2));
  }
}
addEventListener('keydown', (e) => {
  if (e.code === 'Escape' && state === 'paused') pause(false);
});

// ------------------------------------------------------------------ loop
const timer = new THREE.Timer();

function menuCamera(dt) {
  menuT += dt * 0.05;
  const { world, hf } = G;
  const c = new THREE.Vector3(...world.lake.center);
  const fall = new THREE.Vector3(...world.waterfall.top);
  const r = 150;
  const x = c.x + Math.cos(menuT) * r;
  const z = c.z + Math.sin(menuT) * r;
  const y = Math.max(hf.get(x, z), 0) + 38;
  camera.position.set(x, y, z);
  camera.up.set(0, 1, 0);
  camera.lookAt(fall.x, fall.y * 0.5, fall.z);
  camera.fov = 60;
  camera.updateProjectionMatrix();
}

function frame(ts) {
  requestAnimationFrame(frame);
  timer.update(ts);
  const rawDt = timer.getDelta();
  const dt = Math.min(0.05, rawDt);
  if (!G) return;
  resolution.tick(rawDt, state === 'playing');
  const { bird, sky, veg, water, fx, ambient, adventure, hud, battle } = G;
  const br = mode === 'br' && battle.active;

  if (br && (state === 'playing' || state === 'paused')) {
    // the match keeps running while paused: the bird glides on without input
    if (state === 'playing') hotkeys();
    battle.update(dt, input, { paused: state !== 'playing' });
    boundsCooldown -= dt;
    if (bird.boundsHit && boundsCooldown <= 0) {
      hud.toast('Pegunungan terlalu tinggi, kembali ke arena', 2);
      boundsCooldown = 4;
    }
    bird.boundsHit = 0;
  } else if (state === 'playing') {
    hotkeys();
    if (state === 'playing') {
      bird.update(dt, input);
      if (mode === 'adventure') adventure.update(dt, bird, events);
      if (bird.mode === 'ground' && firstLanding) {
        firstLanding = false;
        hud.toast(isTouch ? 'Mendarat. Ketuk Naik untuk terbang lagi' : 'Mendarat. Tekan Spasi untuk terbang lagi', 2.5);
      }
      boundsCooldown -= dt;
      if (bird.boundsHit && boundsCooldown <= 0) {
        hud.toast('Pegunungan terlalu tinggi — kembali ke hutan', 2);
        boundsCooldown = 4;
      }
      bird.boundsHit = 0;
    }
  } else if (state === 'menu' || state === 'lobby') {
    menuCamera(dt);
  }
  battle.updateLocalCosmetics(dt);
  touch?.update({ playing: state === 'playing', br, alive: battle.alive, weapon: battle.weapon, inv: br ? battle.inv : null, zoom: bird.zoom });

  const focus = state === 'menu' || state === 'lobby' || (br && !battle.alive) ? camera.position : bird.pos;
  sky.update(dt, focus);
  foliageUniforms.uTime.value += dt;
  veg.update(camera, scene.fog.density);
  water.setLighting(sky.lightDir, sky.sun.color, sky.ambientLevel, sky.fogColor, sky.hemi.color);
  water.update(dt, camera);
  for (const p of Object.values(fx)) p.update(dt);
  ambient.update(dt, camera.position, sky.fireflies, G.hf);
  if (state === 'playing' || state === 'paused') {
    const target = mode === 'br' ? null : adventure.target(bird.pos);
    hud.update(dt, {
      bird, camera, target, adventure: mode === 'adventure' ? adventure : null, sky,
      extra: mode === 'free' ? `Kecepatan x${bird.speedMul}${isTouch ? '' : '  ·  [ / ] untuk mengatur'}` : '',
    });
    audio.update(dt, { speed: bird.speed, waterDist: water.distanceToFall(bird.pos), dusk: sky.fireflies, inCanopy: bird.inCanopy });
  }
  post.render();
  input.endFrame();
}

loadAll()
  .then((assets) => {
    $('load-text').textContent = 'Menumbuhkan hutan…';
    // let the label paint before the heavy build
    return new Promise((r) => setTimeout(() => r(assets), 30));
  })
  .then((assets) => {
    buildWorld(assets);
    state = 'menu';
    setScreen('menu');
    menuCamera(0);
    const auto = params.get('auto');
    // ?auto=br&name=Bot&room=r1 logs straight in (used by the multi-client test)
    if (auto === 'br' && params.get('name')) {
      state = 'lobby';
      G.battle.login(params.get('name'));
    } else if (auto) start(auto);
  })
  .catch((err) => {
    console.error(err);
    $('load-text').textContent = `Gagal memuat: ${err.message || err}`;
  });

requestAnimationFrame(frame);
