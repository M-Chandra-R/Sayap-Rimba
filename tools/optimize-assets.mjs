// Post-build asset optimizer: compresses the GLBs and textures inside dist/ and adds lite variants for low/mobile.
// usage: node tools/optimize-assets.mjs [dist]   (runs after vite build; public/ stays untouched)
// Writes dist/assets/manifest.json, which the client reads to pick the compressed or lite files.
import fs from 'node:fs';
import path from 'node:path';
import { NodeIO, PropertyType } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { compactPrimitive, dedup, prune, quantize, reorder, textureCompress } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

const DIST = path.resolve(process.argv[2] || 'dist');
const ASSETS = path.join(DIST, 'assets');
const TEX = path.join(DIST, 'textures');
const LITE_TEX = 512; // texture cap for the lite variants
const LITE_ATLAS = 1024; // the leaf atlas packs many leaves, so it keeps more pixels
const TERRAIN_LITE_ERROR = 0.6; // max simplify error for the lite terrain, in metres
const TERRAIN_LOCK_BAND = 2.5; // vertices this close (m) to a water height are never moved

await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
const manifest = { full: {}, lite: {} };
const kb = (n) => `${Math.round(n / 1024)} KB`;
const t0 = Date.now();

// positions stay float: vegetation, loot and terrain chunking transform or read them on the CPU
const compressMesh = (doc) => doc.transform(
  reorder({ encoder: MeshoptEncoder, target: 'size' }),
  quantize({ pattern: /^(NORMAL|COLOR_0)$/, quantizeNormal: 10, quantizeColor: 8 }),
).then(() => doc.createExtension(EXTMeshoptCompression).setRequired(true)
  .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER }));

const webp = (lite) => [
  textureCompress({ encoder: sharp, targetFormat: 'webp', slots: /normalTexture/, quality: 90, ...(lite && { resize: [LITE_TEX, LITE_TEX] }) }),
  textureCompress({ encoder: sharp, targetFormat: 'webp', pattern: /leaf_atlas/, quality: 85, ...(lite && { resize: [LITE_ATLAS, LITE_ATLAS] }) }),
  // the rest; textures already converted above are skipped by format
  textureCompress({ encoder: sharp, targetFormat: 'webp', formats: /^image\/(jpeg|png)$/, quality: 85, ...(lite && { resize: [LITE_TEX, LITE_TEX] }) }),
];

// Fewer triangles on open slopes. Vertices near the lake and plateau water stay put, since the
// shoreline and wet banks come from vertex heights; the splat weights (COLOR_0) count as error too.
function simplifyTerrain(doc) {
  const world = JSON.parse(fs.readFileSync(path.join(ASSETS, 'world.json'), 'utf8'));
  const prim = doc.getRoot().listMeshes()[0].listPrimitives()[0];
  const pos = prim.getAttribute('POSITION').getArray();
  const color = prim.getAttribute('COLOR_0');
  const n = pos.length / 3;
  const splat = new Float32Array(n * 3);
  const lock = new Uint8Array(n);
  const el = [];
  for (let i = 0; i < n; i++) {
    color.getElement(i, el);
    splat.set(el.slice(0, 3), i * 3);
    const y = pos[i * 3 + 1];
    lock[i] = Math.abs(y - world.waterLevel) < TERRAIN_LOCK_BAND || Math.abs(y - world.plateauWater) < TERRAIN_LOCK_BAND ? 1 : 0;
  }
  const [index] = MeshoptSimplifier.simplifyWithAttributes(
    new Uint32Array(prim.getIndices().getArray()), pos, 3, splat, 3, [0.5, 0.5, 0.5], lock,
    0, TERRAIN_LITE_ERROR, ['LockBorder', 'ErrorAbsolute'],
  );
  prim.getIndices().setArray(index);
  compactPrimitive(prim);
}

async function glb(file, lite) {
  const src = path.join(ASSETS, file);
  const doc = await io.read(src);
  // empty nodes are attach points and material names pair LOD meshes, so only data is merged or dropped
  const steps = [
    dedup({ propertyTypes: [PropertyType.ACCESSOR, PropertyType.TEXTURE] }),
    prune({ propertyTypes: [PropertyType.ACCESSOR, PropertyType.TEXTURE], keepAttributes: true }),
  ];
  if (file === 'terrain.glb') {
    // the terrain material is replaced at runtime, so its embedded textures are never used
    doc.getRoot().listTextures().forEach((t) => t.dispose());
    if (lite) simplifyTerrain(doc);
  }
  await doc.transform(...steps, ...webp(lite));
  await compressMesh(doc);
  const rel = lite ? `lite/${file}` : file;
  const out = path.join(ASSETS, rel);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await io.write(out, doc);
  manifest[lite ? 'lite' : 'full'][file] = `/assets/${rel}`;
  return fs.statSync(out).size;
}

async function texture(file, lite) {
  const name = file.replace(/\.(jpe?g|png)$/, '.webp');
  const rel = lite ? `lite/${name}` : name;
  const out = path.join(TEX, rel);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  let img = sharp(path.join(TEX, file));
  if (lite) img = img.resize(LITE_TEX, LITE_TEX, { fit: 'inside', withoutEnlargement: true });
  await img.webp({ quality: /_nrm/.test(file) ? 90 : 85 }).toFile(out);
  manifest[lite ? 'lite' : 'full'][file] = `/textures/${rel}`;
  return fs.statSync(out).size;
}

const glbs = fs.readdirSync(ASSETS).filter((f) => f.endsWith('.glb'));
const texs = fs.readdirSync(TEX).filter((f) => /\.(jpe?g|png)$/.test(f));
let before = 0;
let full = 0;
let lite = 0;
for (const f of glbs) {
  const size = fs.statSync(path.join(ASSETS, f)).size;
  const [a, b] = [await glb(f, true), await glb(f, false)]; // lite first: the full pass overwrites the source
  console.log(`${f}: ${kb(size)} -> ${kb(b)} (lite ${kb(a)})`);
  before += size; full += b; lite += a;
}
for (const f of texs) {
  const size = fs.statSync(path.join(TEX, f)).size;
  const [a, b] = [await texture(f, true), await texture(f, false)];
  fs.rmSync(path.join(TEX, f)); // the manifest points at the webp copies
  console.log(`${f}: ${kb(size)} -> ${kb(b)} (lite ${kb(a)})`);
  before += size; full += b; lite += a;
}
fs.writeFileSync(path.join(ASSETS, 'manifest.json'), JSON.stringify(manifest, null, 1));
console.log(`total ${kb(before)} -> ${kb(full)}, lite ${kb(lite)} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
