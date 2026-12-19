// Dev utility: measure frame times (requestAnimationFrame intervals) at fixed viewpoints.
// Usage: URL=http://127.0.0.1:4173/ node scripts/perf.mjs [presets=medium,high,ultra]
// Note: headless Chrome is vsync-limited to ~60 Hz; results are an upper bound check, not a benchmark.
import { chromium } from '@playwright/test';
const presets = (process.argv[2] ?? 'low,medium,high').split(',');
const views = [
  { name: 'landing', x: -144, z: 145, yaw: 2.6 },
  { name: 'cabin', x: -66, z: 70, yaw: 0.4 },
  { name: 'bridge', x: 2, z: -38, yaw: -1.9 },
  { name: 'tower', x: 140, z: -125, yaw: -2.4 },
  // Worst case for the winter edition: full blizzard snowfall and whiteout fog.
  { name: 'blizzard', x: -66, z: 70, yaw: 0.4, storm: true },
];
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(process.env.URL ?? 'http://127.0.0.1:5173/');
await page.waitForFunction(() => window.__LT__?.state === 'menu', null, { timeout: 120000 });
console.log('GPU:', await page.evaluate(() => { const gl = document.createElement('canvas').getContext('webgl2'); const e = gl.getExtension('WEBGL_debug_renderer_info'); return gl.getParameter(e.UNMASKED_RENDERER_WEBGL); }));
for (const preset of presets) {
  await page.evaluate(async (preset) => {
    const g = window.__LT__;
    g.testMode = true;
    g.settings.graphics = { preset, ...g.presetsForTest[preset] };
    g.screens.onSettingsChanged(g.settings);
    await g.startExpedition(12345);
    await new Promise((r) => setTimeout(r, 300));
    g.skipIntro();
  }, preset);
  await page.waitForFunction(() => window.__LT__.state === 'playing');
  for (const v of views) {
    const r = await page.evaluate(async (v) => {
      const g = window.__LT__;
      if (v.storm) g.env.setPreset('blizzard', true);
      g.player.spawn(v.x, v.z, v.yaw);
      await new Promise((r) => setTimeout(r, 1500));
      const times = [];
      let last = performance.now();
      await new Promise((resolve) => {
        const end = last + 6000;
        const tick = (t) => { times.push(t - last); last = t; if (t < end) requestAnimationFrame(tick); else resolve(); };
        requestAnimationFrame(tick);
      });
      times.sort((a, b) => a - b);
      const avg = times.reduce((a, b) => a + b, 0) / times.length;
      const info = g.renderer.renderer.info.render;
      return { avgMs: +avg.toFixed(2), p95Ms: +times[Math.floor(times.length * 0.95)].toFixed(2), fps: +(1000 / avg).toFixed(1), tris: info.triangles, calls: info.calls };
    }, v);
    console.log(preset.padEnd(7), v.name.padEnd(8), JSON.stringify(r));
  }
}
await browser.close();
