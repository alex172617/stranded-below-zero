// Downloads the CC0 assets used by STRANDED from Poly Haven
// (https://polyhaven.com, CC0 1.0). Verifies MD5 checksums from the API.
// Usage: npm run assets:fetch
import { createHash } from 'node:crypto';
import { mkdir, writeFile, readFile, access } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const ROOT = new URL('../public/assets/', import.meta.url).pathname;
const SRC_ROOT = new URL('../assets-src/', import.meta.url).pathname;
const API = 'https://api.polyhaven.com/files/';

// Texture sets: [polyhavenId, maps wanted]
export const TEXTURES = [
  ['forest_leaves_04', ['Diffuse', 'nor_gl', 'arm']],
  ['mud_forest', ['Diffuse', 'nor_gl', 'arm']],
  ['rock_face_03', ['Diffuse', 'nor_gl', 'arm']],
  ['river_small_rocks', ['Diffuse', 'nor_gl', 'arm']],
  ['forest_ground_04', ['Diffuse', 'nor_gl', 'arm']],
  ['bark_brown_02', ['Diffuse', 'nor_gl', 'arm']],
  ['mossy_rock', ['Diffuse', 'nor_gl', 'arm']],
  ['weathered_planks', ['Diffuse', 'nor_gl', 'arm']],
  ['wood_planks_grey', ['Diffuse', 'nor_gl', 'arm']],
  ['rusty_metal_sheet', ['Diffuse', 'nor_gl', 'arm']],
  ['green_metal_rust', ['Diffuse', 'nor_gl', 'arm']],
];

export const MODELS = [
  // Below Zero: fern_02 and pine_roots are not used (buried under snow), and there are no cedars or
  // ponderosa pines in its Alaskan forest, so those assets are not fetched.
  'rock_moss_set_01', 'rock_moss_set_02', 'tree_stump_01', 'dead_tree_trunk',
  'dry_branches_medium_01', 'vintage_radio_transceiver', 'wooden_crate_02', 'vintage_flashlight',
  'WoodenTable_01', 'barrel_stove', 'rock_07', 'portable_generator',
];

const md5 = (buf) => createHash('md5').update(buf).digest('hex');
const exists = (p) => access(p).then(() => true, () => false);

async function download(url, dest, expectedMd5) {
  if (await exists(dest)) {
    const cur = await readFile(dest);
    if (!expectedMd5 || md5(cur) === expectedMd5) return 'cached';
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (expectedMd5 && md5(buf) !== expectedMd5) throw new Error(`MD5 mismatch for ${url}`);
  await mkdir(dirname(dest), { recursive: true });
  await writeFile(dest, buf);
  return 'downloaded';
}

async function files(id) {
  const res = await fetch(API + id);
  if (!res.ok) throw new Error(`API ${res.status} for ${id}`);
  return res.json();
}

const manifest = { source: 'Poly Haven (polyhaven.com)', license: 'CC0 1.0', fetched: new Date().toISOString(), textures: {}, models: {} };

for (const [id, maps] of TEXTURES) {
  const f = await files(id);
  manifest.textures[id] = {};
  for (const m of maps) {
    const e = f[m]?.['1k']?.jpg;
    if (!e) { console.warn(`! ${id} has no 1k jpg ${m}`); continue; }
    const name = `${m === 'Diffuse' ? 'diff' : m}.jpg`;
    const st = await download(e.url, join(ROOT, 'textures', id, name), e.md5);
    manifest.textures[id][m] = `textures/${id}/${name}`;
    console.log(`${st.padEnd(10)} textures/${id}/${name}`);
  }
}

for (const id of MODELS) {
  const f = await files(id);
  const g = f.gltf?.['1k']?.gltf;
  if (!g) { console.warn(`! ${id} has no 1k gltf`); continue; }
  const dir = join(SRC_ROOT, 'models', id);
  await download(g.url, join(dir, `${id}.gltf`), g.md5);
  for (const [rel, e] of Object.entries(g.include)) await download(e.url, join(dir, rel), e.md5);
  manifest.models[id] = `models/${id}.glb (packed from assets-src/models/${id})`;
  console.log(`ok         assets-src/models/${id}`);
}

await writeFile(join(ROOT, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log('Done.');

// Source textures for the Blender-built models (scripts/blender/*.py). Only needed to rebuild those
// models, not to run the game: npm run assets:fetch -- --blender-sources
// [polyhavenId, Poly Haven map key, resolution, path under assets-src/]
const HELI_SETS = ['blue_metal_plate', 'rubber_tiles', 'denim_fabric_04', 'metal_plate'];
export const BLENDER_SOURCES = [
  ...HELI_SETS.flatMap((id) => ['Diffuse', 'nor_gl', 'arm'].map((k) => [id, k, '1k', `heli/${id}_${k}_1k.jpg`])),
];
if (process.argv.includes('--blender-sources')) {
  const listings = {};
  for (const [id, key, res, rel] of BLENDER_SOURCES) {
    listings[id] ??= await files(id);
    const e = listings[id][key]?.[res]?.jpg;
    if (!e) { console.warn(`! ${id} has no ${res} jpg ${key}`); continue; }
    const st = await download(e.url, join(SRC_ROOT, rel), e.md5);
    console.log(`${st.padEnd(10)} assets-src/${rel}`);
  }
}
