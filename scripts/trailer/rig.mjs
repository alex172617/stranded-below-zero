// Recording rig for the gameplay trailer (dev tooling only, not part of the game).
// Launches headless Chrome on the game with virtual time (vtime.js), the Ultra preset
// and no FPS overlay, and captures frame-exact clips into ffmpeg.
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FFMPEG = process.env.FFMPEG ?? (fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg');
export const FPS = 60;

const SETTINGS = {
  graphics: { preset: 'ultra', resolutionScale: 1, shadowQuality: 3, renderDistance: 520, vegetationDensity: 1.25, postProcessing: true, antialias: true },
  mouseSensitivity: 1,
  invertY: false,
  fov: 72,
  viewmodelFov: 58,
  reducedMotion: false,
  headBob: 0.6,
  subtitles: true,
  volumeMaster: 0,
  volumeAmbience: 0,
  volumeEffects: 0,
  volumeMusic: 0,
  showFps: false,
};

export async function launch({ url = process.env.URL ?? 'http://127.0.0.1:4173/', scale = Number(process.env.SCALE ?? 2), width = 1920, height = 1080 } = {}) {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal', '--hide-scrollbars', '--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
  });
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale });
  await context.addInitScript({ path: path.join(HERE, 'vtime.js') });
  await context.addInitScript((s) => {
    try {
      localStorage.setItem('bz.settings.v1', JSON.stringify(s));
    } catch {}
  }, SETTINGS);
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => (m.type() === 'error' || /context|webgl/i.test(m.text())) && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForFunction(() => window.__LT__?.state === 'menu', null, { timeout: 180000 });
  // Recording: pin the render scale (dynamic resolution would change sharpness mid-shot),
  // and hide the cursor and the intro's skip hint.
  await page.evaluate(() => {
    const g = window.__LT__;
    g.testMode = true;
    g.renderer.adapt = () => {};
    const cv = g.renderer.renderer?.domElement ?? document.querySelector('canvas');
    cv?.addEventListener('webglcontextlost', () => console.error('WEBGL CONTEXT LOST at frame ' + window.__vt?.frame));
    const st = document.createElement('style');
    st.textContent = '* { cursor: none !important; } .skip-hint { display: none !important; } .fps { display: none !important; }';
    document.head.append(st);
  });
  const cdp = await context.newCDPSession(page);
  return { browser, context, page, cdp, errors, width, height, scale };
}

/**
 * Captures `frames` frames into an MP4 clip (1920x1080, 60 fps, no audio). `before(i)`
 * runs in Node before each frame (for scripted actions at exact frames).
 */
export async function capture(rig, file, frames, { before, crf = 12 } = {}) {
  const { page, cdp, width, height } = rig;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const ff = spawn(FFMPEG, [
    '-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'png', '-i', '-',
    '-vf', `scale=${width}:${height}:flags=lanczos,format=yuv420p`,
    '-c:v', 'libx264', '-preset', 'slow', '-crf', String(crf), '-profile:v', 'high', '-bf', '2', '-g', '60', '-an', file,
  ], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise((res, rej) => ff.on('close', (c) => (c === 0 ? res() : rej(new Error(`ffmpeg ${c}`)))));
  await page.evaluate(() => window.__vt.enable());
  const t0 = Date.now();
  for (let i = 0; i < frames; i++) {
    if (before) await before(i);
    await page.evaluate(() => window.__vt.step());
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true });
    if (!ff.stdin.write(Buffer.from(data, 'base64'))) await new Promise((r) => ff.stdin.once('drain', r));
    if (i % 120 === 119) process.stdout.write(`  ${path.basename(file)} ${i + 1}/${frames} (${((Date.now() - t0) / (i + 1)).toFixed(0)} ms/frame)\n`);
  }
  ff.stdin.end();
  await done;
  return (Date.now() - t0) / frames;
}

/** Steps virtual time without capturing (to let a scene settle at full frame rate). */
export async function settle(rig, frames) {
  await rig.page.evaluate((n) => {
    window.__vt.enable();
    for (let i = 0; i < n; i++) window.__vt.step();
  }, frames);
}
