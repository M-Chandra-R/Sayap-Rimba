// Headless screenshot helper for checking the game visually.
// usage: node tools/shot.mjs --query "auto=free" --eval "setPose(...)" --wait 4000 --out shots/a.png
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, v, i, arr) => (v.startsWith('--') ? [...acc, [v.slice(2), arr[i + 1]]] : acc), []),
);
const url = `${args.base ?? 'http://localhost:5173'}/?${args.query ?? ''}`;
const out = args.out ?? 'shots/shot.png';
const [w, h] = (args.size ?? '1280x720').split('x').map(Number);
const chrome = args.chrome ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
fs.mkdirSync(path.dirname(out), { recursive: true });

const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: 'new',
  args: ['--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=d3d11', '--enable-unsafe-swiftshader', `--window-size=${w},${h}`],
  defaultViewport: { width: w, height: h },
});
const page = await browser.newPage();
const logs = [];
page.on('console', (m) => {
  if (['error', 'warning', 'warn'].includes(m.type())) logs.push(`[${m.type()}] ${m.text()}`);
});
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
await page.goto(url, { waitUntil: 'domcontentloaded' });
await page.waitForFunction('window.__game !== undefined', { timeout: 120000 });
const t0 = Date.now();
if (args.eval) await page.evaluate(`(() => { const g = window.__game; const { setPose, bird, sky, start } = g; ${args.eval} })()`);
await new Promise((r) => setTimeout(r, Number(args.wait ?? 3000)));
if (args.eval2) await page.evaluate(`(() => { const g = window.__game; const { setPose, bird, sky } = g; ${args.eval2} })()`);
if (args.wait2) await new Promise((r) => setTimeout(r, Number(args.wait2)));
const info = await page.evaluate(() => {
  const g = window.__game;
  const r = g.renderer.info;
  return { calls: r.render.calls, tris: r.render.triangles, gpu: (() => {
    const gl = g.renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'n/a';
  })() };
});
// rough fps over one second
const fps = await page.evaluate(() => new Promise((res) => {
  let n = 0;
  const t = performance.now();
  const f = () => { n++; if (performance.now() - t < 1000) requestAnimationFrame(f); else res(n); };
  requestAnimationFrame(f);
}));
await page.screenshot({ path: out });
console.log(JSON.stringify({ out, ms: Date.now() - t0, fps, ...info }));
for (const l of logs.slice(0, 30)) console.log(l);
await browser.close();
