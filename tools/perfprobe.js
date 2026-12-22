// Injected by shot.mjs --eval: fps / triangles with each optimisation switched off in turn.
// Optional pose: window.__probePose = [x, y, z, yaw, pitch] before injecting.
const { veg, renderer, water } = g;
bird.updateFlight = () => {};
setPose(...(window.__probePose || [-60, 40, 110, 0.6, -0.15]));
const cul = veg.culling;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fps = () => new Promise((res) => {
  let n = 0;
  const t = performance.now();
  const f = () => { n++; if (performance.now() - t < 2000) requestAnimationFrame(f); else res(n / 2); };
  requestAnimationFrame(f);
});
const tris = () => new Promise((res) => {
  renderer.info.autoReset = false;
  renderer.info.reset();
  requestAnimationFrame(() => {
    const { triangles, calls } = renderer.info.render;
    renderer.info.autoReset = true;
    res(`${(triangles / 1e6).toFixed(2)}M tris ${calls} calls`);
  });
});
const lodBackup = cul.sets.map((s) => s.lodDist);
const waterCull = water.cullReflection.bind(water);
const configs = [
  ['all on', () => {}],
  ['no culling (LOD only)', () => { cul.enabled = false; }],
  ['no LOD (culling only)', () => { cul.sets.forEach((s) => (s.lodDist = s.lodDist.map(() => 1e9))); }],
  ['no culling + no LOD', () => { cul.enabled = false; cul.sets.forEach((s) => (s.lodDist = s.lodDist.map(() => 1e9))); }],
  ['no reflection culling', () => { water.cullReflection = () => { water.water.visible = true; }; }],
];
(async () => {
  const out = [];
  await sleep(2500);
  for (const [name, on] of configs) {
    cul.enabled = true;
    cul.sets.forEach((s, i) => (s.lodDist = lodBackup[i]));
    water.cullReflection = waterCull;
    on();
    cul.dirty = true;
    await sleep(1000);
    out.push(`${name}: ${await fps()} fps, ${await tris()}`);
  }
  cul.enabled = true;
  cul.sets.forEach((s, i) => (s.lodDist = lodBackup[i]));
  water.cullReflection = waterCull;
  cul.dirty = true;
  console.warn('PROBE\n' + out.join('\n'));
})();
