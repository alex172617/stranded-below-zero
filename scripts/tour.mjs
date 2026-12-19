// Dev utility: start an expedition (test mode) and screenshot a list of viewpoints.
// Usage: node scripts/tour.mjs '[{"name":"cabin","x":-66,"z":70,"yaw":0.4}]'
// Visit landmarks and screenshot each.
import { chromium } from '@playwright/test';
const SP = process.env.OUT ?? 'screenshots/';
const views = JSON.parse(process.argv[2]);
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const logs = [];
page.on('console', (m) => { if (['error'].includes(m.type())) logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
await page.goto('http://127.0.0.1:5173/');
await page.waitForFunction(() => window.__LT__ && window.__LT__.state === 'menu', null, { timeout: 120000 });
await page.evaluate(async () => { const g = window.__LT__; g.testMode = true; g.settings.showFps = true; await g.startExpedition(12345); await new Promise(r => setTimeout(r, 500)); g.skipIntro(); await new Promise(r => setTimeout(r, 1500)); });
for (const v of views) {
  await page.evaluate((v) => { const g = window.__LT__; g.player.spawn(v.x, v.z, v.yaw); g.player.pitch = v.pitch ?? 0; if (v.time) g.env.time = v.time; if (v.weather) g.env.setPreset(v.weather, true); }, v);
  await page.waitForTimeout(v.wait ?? 2500);
  await page.screenshot({ path: SP + v.name + '.png' });
  const fps = await page.evaluate(() => window.__LT__.fpsText);
  console.log(v.name, fps);
}
console.log(logs.slice(0, 20).join('\n'));
await browser.close();
