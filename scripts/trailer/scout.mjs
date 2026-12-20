// Trailer scouting: renders still frames from free-camera viewpoints.
// Usage: node scripts/trailer/scout.mjs views.json outDir
// views: [{ name, pos: [x, dy, z], look: [x, dy, z], time: 12.0, weather: 'clear', fov: 50 }]
// dy is metres above the ground at that x/z.
import fs from 'node:fs';
import { launch, settle } from './rig.mjs';

const views = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const out = process.argv[3] ?? 'screenshots/scout/';
fs.mkdirSync(out, { recursive: true });
const rig = await launch({ scale: Number(process.env.SCALE ?? 1) });
const { page } = rig;
await page.evaluate(async (seed) => {
  const g = window.__LT__;
  await g.startExpedition(seed);
  await new Promise((r) => setTimeout(r, 400));
  g.skipIntro();
}, parseInt('winter26', 36) >>> 0);
await page.waitForFunction(() => window.__LT__.state === 'playing', null, { timeout: 60000 });
await page.waitForTimeout(1500);
for (const v of views) {
  await page.evaluate((v) => {
    const g = window.__LT__;
    g.state = 'cine';
    g.hud.show(false);
    g.hud.clearCaptions();
    if (v.time !== undefined) g.env.time = v.time * 60; // hours -> game minutes
    g.mission?.cancelMessages();
    if (v.weather) g.env.setPreset(v.weather, true);
    const h = (x, z) => g.world.hf.height(x, z);
    const [px, py, pz] = v.pos;
    const [lx, ly, lz] = v.look;
    window.__vt.onFrame = () => {
      g.hud.clearCaptions();
      g.camera.position.set(px, h(px, pz) + py, pz);
      g.camera.fov = v.fov ?? 50;
      g.camera.updateProjectionMatrix();
      g.camera.lookAt(lx, h(lx, lz) + ly, lz);
    };
  }, v);
  await settle(rig, 90);
  await page.screenshot({ path: `${out}${v.name}.png` });
  console.log('shot', v.name);
}
console.log('errors', rig.errors.slice(0, 5));
await rig.browser.close();
