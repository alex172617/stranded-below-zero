// Checks a GLB from public/ in three.js (headless Chrome, dev server must be running):
// triangles + materials per LOD (or for the whole model when it has no *LOD<n> nodes), mean crown colour
// per LOD under the game's daylight rig, named empty nodes, bounds, load errors, and optionally a
// screenshot (a LOD lineup, or a three-quarter view of a single model). Used to calibrate impostors against the real renderer: compare the
// crown colour of LOD0 (shadowed) with the last LOD (unshadowed, as drawn at distance).
//
//   node scripts/model-check.mjs assets/models/heli_utility.glb [--shot out.png] [--json]
//
// Env: URL (default http://localhost:5173/)
import { chromium } from 'playwright';

const args = process.argv.slice(2);
const glb = '/' + (args.find(a => !a.startsWith('--') && a.endsWith('.glb')) ?? 'assets/models/heli_utility.glb').replace(/^\/?(public\/)?/, '');
const shotIdx = args.indexOf('--shot');
const shot = shotIdx >= 0 ? args[shotIdx + 1] : null;
const url = process.env.URL ?? 'http://localhost:5173/';

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1800, height: 1000 } });
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto(url, { waitUntil: 'domcontentloaded' });

const result = await page.evaluate(async ({ glb, wantShot }) => {
  const THREE = await import('/node_modules/three/build/three.module.js');
  const { GLTFLoader } = await import('/node_modules/three/examples/jsm/loaders/GLTFLoader.js');
  const { MeshoptDecoder } = await import('/node_modules/three/examples/jsm/libs/meshopt_decoder.module.js');
  document.body.innerHTML = '';
  const r = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  r.setSize(1800, 1000);
  r.outputColorSpace = THREE.SRGBColorSpace;
  r.toneMapping = THREE.ACESFilmicToneMapping;
  r.shadowMap.enabled = true;
  document.body.appendChild(r.domElement);

  // Same daylight rig as src/environment/Environment.ts at noon, clear sky.
  const scene = new THREE.Scene();
  const hemi = new THREE.HemisphereLight(0x9fb4c8, 0x3a3426, 1.0);
  const sun = new THREE.DirectionalLight(0xffffff, 2.0);
  sun.position.set(-30, 40, 35);
  sun.castShadow = true;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.04;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -45, right: 45, top: 45, bottom: -45, far: 160 });
  scene.add(hemi, sun);

  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const g = await loader.loadAsync(glb);
  const lods = [];
  g.scene.traverse(o => { if (/LOD\d$/.test(o.name)) lods.push(o); });
  lods.sort((a, b) => a.name.localeCompare(b.name));
  const single = lods.length === 0;
  if (single) { g.scene.name = 'model'; lods.push(g.scene); }
  const nodes = [];
  g.scene.traverse(o => { if (!o.isMesh && o.name && o !== g.scene) nodes.push(o.name); });

  const report = {};
  for (const lod of lods) {
    const e = { tris: 0, materials: [] };
    // The last LOD is the far impostor: the game draws it beyond the shadow distance, so it is
    // measured unshadowed; nearer LODs cast and receive shadows as they do in the game.
    const far = lod === lods[lods.length - 1] && lods.length > 1;
    lod.traverse(m => {
      if (!m.isMesh) return;
      m.castShadow = m.receiveShadow = !far;
      e.tris += (m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count) / 3;
      e.materials.push(`${m.material.name} alphaTest=${m.material.alphaTest} doubleSided=${m.material.side === 2}`);
    });
    report[lod.name] = e;
  }

  // Crown colour per LOD: render each alone on black, average lit pixels in the upper half.
  const cam = new THREE.PerspectiveCamera(35, 1.8, 0.1, 1000);
  const W = 1800, H = 1000, px = new Uint8Array(W * H * 4);
  const box = new THREE.Box3().setFromObject(lods[0]);
  const size = box.getSize(new THREE.Vector3());
  const midY = box.min.y + size.y * 0.5;
  scene.background = new THREE.Color(0, 0, 0);
  for (const lod of lods) {
    const holder = lod.parent;
    scene.add(lod);
    lod.position.set(0, 0, 0);
    cam.position.set(0, midY, size.y * 1.9);
    cam.lookAt(0, midY, 0);
    r.render(scene, cam);
    const gl = r.getContext();
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const s = [0, 0, 0];
    let n = 0;
    for (let y = H * 0.5; y < H; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (px[i] + px[i + 1] + px[i + 2] > 0) { s[0] += px[i]; s[1] += px[i + 1]; s[2] += px[i + 2]; n++; }
    }
    report[lod.name].crownSRGB = s.map(v => +(v / Math.max(n, 1)).toFixed(1));
    report[lod.name].crownPixels = n;
    if (holder) holder.add(lod);
  }
  report._nodes = nodes;
  report._size = size.toArray().map(v => +v.toFixed(2));

  if (wantShot) {
    scene.background = new THREE.Color(0x9fb4c8);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshStandardMaterial({ color: 0x3b3226, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);
    const gap = Math.max(size.x, size.z) * 1.25;
    lods.forEach((lod, i) => { scene.add(lod); lod.position.set((i - (lods.length - 1) / 2) * gap, 0, 0); });
    cam.fov = 32;
    cam.updateProjectionMatrix();
    if (single) {
      const ext = Math.max(size.x, size.y, size.z);
      cam.position.set(-ext * 0.75, ext * 0.32, -ext * 0.95);
      cam.lookAt(0, size.y * 0.45, 0);
    } else {
      cam.position.set(0, 4, size.y * 2.45);
      cam.lookAt(0, size.y * 0.45, 0);
    }
    r.render(scene, cam);
  }
  return report;
}, { glb, wantShot: !!shot });

if (shot) await page.screenshot({ path: shot });
await browser.close();
if (args.includes('--json')) console.log(JSON.stringify({ glb, lods: result, errors }));
else {
  console.log(glb);
  const { _nodes, _size, ...entries } = result;
  console.log('  size (x, y, z m):', _size.join(' x '), '| named nodes:', _nodes.join(', '));
  for (const [k, v] of Object.entries(entries)) console.log(`  ${k}: ${v.tris} tris, crown sRGB ${v.crownSRGB.join(',')} (${v.crownPixels} px) | ${v.materials.join('; ')}`);
  console.log('  errors:', errors.length ? errors : 'none');
}
