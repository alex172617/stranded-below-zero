// Records the gameplay trailer shot by shot (dev tooling only, not part of the game).
//
//   node scripts/trailer/record.mjs [--preview] [shot ...]
//
// Needs the production preview (npm run build && npm run preview) or URL=... Shots and
// their order live in shots.js. Every shot of a session runs (unselected ones without
// capture, so the game reaches the same state); selected shots are written to
// assets-src/trailer/clips/<shot>.mp4 (1920x1080, 60 fps, no audio), or with --preview
// to contact sheets (one frame every half second) in assets-src/trailer/preview/.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { launch, capture, FFMPEG } from './rig.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const OUT = process.env.OUT ?? path.join(ROOT, 'assets-src/trailer/');
const args = process.argv.slice(2);
const preview = args.includes('--preview');
const only = args.filter((a) => !a.startsWith('--'));

// The shot order, read from window.SHOT_ORDER in shots.js.
const order = JSON.parse(/window\.SHOT_ORDER = (\[[^\]]*\])/.exec(fs.readFileSync(path.join(HERE, 'shots.js'), 'utf8'))[1].replace(/'/g, '"'));

async function run(sessionShots) {
  const rig = await launch({ scale: preview ? 1 : Number(process.env.SCALE ?? 2) });
  const { page } = rig;
  await page.addScriptTag({ path: path.join(HERE, 'shots.js') });
  const info = await page.evaluate((names) => names.map((n) => ({ n, session: window.SHOTS[n].session, frames: window.SHOTS[n].frames })), sessionShots);
  for (const { n, frames } of info) {
    const t0 = Date.now();
    try {
    await page.evaluate(async (n) => {
      window.D.noRender = true;
      await window.SHOTS[n].setup?.();
      window.D.noRender = false;
      window.__vt.enable();
      const s = window.SHOTS[n];
      const f0 = window.__vt.frame;
      window.__vt.onFrame = (t, f) => s.frame?.(window.D, (f - f0 - 1) / 60);
    }, n);
    const want = only.length === 0 || only.includes(n);
    if (!frames) {
      // setup-only step
    } else if (!want) {
      await page.evaluate(async (frames) => {
        window.D.noRender = true;
        await window.D.advance(frames / 60);
        window.D.noRender = false;
      }, frames);
    } else if (preview) {
      const dir = path.join(OUT, 'preview', n);
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      let k = 0;
      for (let i = 0; i < frames; i++) {
        await page.evaluate(() => window.__vt.step());
        if (i % 30 === 0) await page.screenshot({ path: path.join(dir, `${String(k++).padStart(3, '0')}.jpg`), type: 'jpeg', quality: 80 });
      }
      const sheet = path.join(OUT, 'preview', `${n}.jpg`);
      const cols = Math.min(5, k);
      spawnSync(FFMPEG, ['-y', '-loglevel', 'error', '-framerate', '1', '-i', path.join(dir, '%03d.jpg'), '-vf', `scale=384:-1,tile=${cols}x${Math.ceil(k / cols)}`, '-frames:v', '1', sheet]);
      console.log('sheet', sheet);
    } else {
      const ms = await capture(rig, path.join(OUT, 'clips', `${n}.mp4`), frames);
      console.log(`clip ${n}: ${frames} frames, ${ms.toFixed(0)} ms/frame`);
    }
    await page.evaluate((n) => {
      window.__vt.onFrame = null;
      window.SHOTS[n].after?.();
    }, n);
    console.log(`${n} done in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    } catch (e) {
      console.log(`${n} FAILED: ${String(e.message).split('\n')[0]}`);
      await page.evaluate(() => { window.__vt.onFrame = null; window.D.noRender = false; }).catch(() => {});
    }
  }
  if (rig.errors.length) console.log('page errors:', rig.errors.slice(0, 8));
  await rig.browser.close();
}

// Sessions in order of first appearance.
const sessions = [];
const sessionOf = {};
// Each shot's session, read from its "session: '...'" in shots.js.
const src = fs.readFileSync(path.join(HERE, 'shots.js'), 'utf8');
for (const n of order) {
  const m = new RegExp(`\\b${n}: \\{\\s*session: '([^']+)'`).exec(src);
  const s = m ? m[1] : 'main';
  sessionOf[n] = s;
  if (!sessions.includes(s)) sessions.push(s);
}
for (const s of sessions) {
  const shots = order.filter((n) => sessionOf[n] === s);
  if (only.length && !shots.some((n) => only.includes(n))) continue;
  // Shots after the last selected one in a session are not needed.
  const last = only.length ? Math.max(...shots.map((n, i) => (only.includes(n) ? i : -1))) : shots.length - 1;
  console.log(`session ${s}: ${shots.slice(0, last + 1).join(', ')}`);
  await run(shots.slice(0, last + 1));
}
