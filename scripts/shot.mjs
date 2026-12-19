// Dev utility: open the game in headless Chrome, wait, run optional JS, screenshot.
// Usage: node scripts/shot.mjs <out.png> [waitMs] [evalFile]
import { chromium } from '@playwright/test';
import { readFileSync } from 'node:fs';
const [out = 'shot.png', wait = '8000', evalFile] = process.argv.slice(2);
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const logs = [];
page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
await page.goto(process.env.URL ?? 'http://127.0.0.1:5173/');
const t0 = Date.now();
await page.waitForFunction(() => window.__LT__ && window.__LT__.state !== 'loading', null, { timeout: 120000 }).catch(() => logs.push('[timeout] still loading'));
console.log('load ms', Date.now() - t0);
await page.waitForTimeout(Number(wait));
if (evalFile) {
  const code = readFileSync(evalFile, 'utf8');
  const r = await page.evaluate(code).catch((e) => `EVAL ERROR ${e.message}`);
  console.log('eval:', typeof r === 'string' ? r : JSON.stringify(r));
}
await page.screenshot({ path: out });
const info = await page.evaluate(() => { const g = window.__LT__; if (!g) return null; const i = g.renderer.renderer.info; return { state: g.state, calls: i.render.calls, tris: i.render.triangles, fps: g.fpsText, gl: (() => { const c = g.renderer.renderer.getContext(); const d = c.getExtension('WEBGL_debug_renderer_info'); return d ? c.getParameter(d.UNMASKED_RENDERER_WEBGL) : 'n/a'; })() }; });
console.log('info', JSON.stringify(info));
console.log(logs.slice(0, 30).join('\n'));
await browser.close();
