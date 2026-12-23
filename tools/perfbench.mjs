// Render benchmark: draw calls, triangles, render passes, CPU render time and fps at fixed poses.
// usage: node tools/perfbench.mjs <base url> <label> [quality...]
//   e.g. node tools/perfbench.mjs http://localhost:7778 before low medium
// Writes shots/perf/<label>.json (git-ignored). Headless fps is only a relative signal (software GL); the counts are exact.
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';

const [base = 'http://localhost:7777', label = 'run', ...qs] = process.argv.slice(2);
const qualities = qs.length ? qs : ['low', 'medium'];
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const DEVICES = {
  desktop: { width: 1280, height: 720 },
  phone: { width: 844, height: 390, isMobile: true, hasTouch: true, isLandscape: true, deviceScaleFactor: 3 },
};
// [x, y, z, yaw, pitch]: over the forest, and low over the lake looking at the waterfall
const POSES = { forest: [-60, 40, 110, 0.6, -0.15], lake: null };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=d3d11', '--enable-unsafe-swiftshader'] });
const results = {};

for (const [dev, viewport] of Object.entries(DEVICES)) {
  for (const q of qualities) {
    const page = await browser.newPage();
    await page.setViewport(viewport);
    const t0 = Date.now();
    await page.goto(`${base}/?debug&q=${q}&auto=free`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction('window.__game?.bird && !document.getElementById("hud").classList.contains("hidden")', { timeout: 180000 });
    const loadMs = Date.now() - t0;
    await sleep(1500);
    const bytes = await page.evaluate(() => performance.getEntriesByType('resource').reduce((s, e) => s + (e.encodedBodySize || 0), 0));
    const row = { loadMs, downloadMB: +(bytes / 1e6).toFixed(2) };
    for (const [name, pose] of Object.entries(POSES)) {
      row[name] = await page.evaluate(async (pose) => {
        const g = window.__game;
        const { renderer, world, hf } = g;
        g.bird.updateFlight = () => {};
        if (pose) g.setPose(...pose);
        else {
          const [cx, , cz] = world.lake.center;
          const [fx, , fz] = world.waterfall.top;
          const yaw = Math.atan2(-(fx - cx), -(fz - cz));
          g.setPose(cx - Math.sin(yaw) * -60, Math.max(hf.get(cx, cz), world.waterLevel) + 6, cz - Math.cos(yaw) * -60, yaw, 0.02);
        }
        const wait = (n) => new Promise((r) => { const f = () => (--n <= 0 ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); });
        await wait(30);
        // count render() calls per frame (shadow maps are inside, mirror/reflection renders are nested calls)
        const orig = renderer.render.bind(renderer);
        let passes = 0;
        let depth = 0;
        let cpu = 0;
        renderer.render = (s, c) => {
          passes++;
          const t = depth === 0 ? performance.now() : 0;
          depth++;
          orig(s, c);
          depth--;
          if (depth === 0) cpu += performance.now() - t;
        };
        renderer.info.autoReset = false;
        await wait(2);
        // averaged over 8 frames: shadows and reflections may refresh on alternate frames
        const N = 8;
        renderer.info.reset();
        passes = 0;
        await wait(N);
        const calls = Math.round(renderer.info.render.calls / N);
        const triangles = renderer.info.render.triangles / N;
        const framePasses = +(passes / N).toFixed(2);
        renderer.info.autoReset = true;
        // fps + CPU time spent inside render() over 3 s
        passes = 0;
        cpu = 0;
        let frames = 0;
        const t = performance.now();
        await new Promise((r) => { const f = () => { frames++; if (performance.now() - t < 3000) requestAnimationFrame(f); else r(); }; requestAnimationFrame(f); });
        const secs = (performance.now() - t) / 1000;
        renderer.render = orig;
        const mem = renderer.info.memory;
        return {
          calls, ktris: Math.round(triangles / 1000), passes: framePasses, fps: +(frames / secs).toFixed(1),
          cpuMsPerFrame: +(cpu / frames).toFixed(2), textures: mem.textures, geometries: mem.geometries,
          pixels: `${renderer.domElement.width}x${renderer.domElement.height}`,
        };
      }, pose);
    }
    results[`${dev}/${q}`] = row;
    console.log(`${dev}/${q}`, JSON.stringify(row));
    await page.close();
  }
}
fs.mkdirSync('shots/perf', { recursive: true });
fs.writeFileSync(`shots/perf/${label}.json`, JSON.stringify(results, null, 1));
await browser.close();
