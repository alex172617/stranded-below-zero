// Gallery stills (dev tooling only, not part of the game): real renders from the trailer
// shots, 3840x2560 (3:2) JPGs.
//
//   node scripts/trailer/stills.mjs [--draft] [still ...]
//
// Reuses the trailer rig (virtual time, Ultra preset) and shots.js: every shot of a
// session runs in SHOT_ORDER order (without rendering) so the game reaches the same state
// as in the trailer; at each still's moment `t` in its shot the scene renders for half a
// second and the frame is saved. A still may override the camera (`cam`, evaluated in the
// page as (D, t) => ..., applied after the shot's own camera) and hide the hands.
// `hud: false` (the default) hides every DOM element over the canvas.
// --draft renders at 1x (1920x1280) into the draft folder for framing checks.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { launch, FFMPEG } from './rig.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const draft = args.includes('--draft');
const only = args.filter((a) => !a.startsWith('--'));
const OUT = process.env.OUT ?? (draft ? path.join(os.tmpdir(), 'sbz-stills-draft') : path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets-src', 'trailer', 'stills'));
const MAX_BYTES = 4.8 * 1024 * 1024;

/**
 * name: output file (without .jpg); shot: the shots.js shot; t: seconds into it.
 * cam: optional camera override (page-side source of (D, t) => void).
 * hud: keep the HUD and other overlays. prep: optional page-side (D) => void run just before
 * the half second of rendering.
 */
// Free camera beside an animal (side-on, `d` m out, `side` = +1/-1), aimed a little ahead of it for lead room.
const beside = (who, d, side, h, lookH, fov, ahead = 1.5) => `(D) => {
  const a = D.${who}; const fx = Math.sin(a.yaw), fz = Math.cos(a.yaw);
  const x = a.pos.x + ${side} * fz * ${d} + fx * ${d * 0.4}, z = a.pos.z - ${side} * fx * ${d} + fz * ${d * 0.4};
  D.cam(x, D.h(x, z) + ${h}, z, a.pos.x + fx * ${ahead}, a.pos.y + ${lookH}, a.pos.z + fz * ${ahead}, ${fov});
}`;
const STILLS = [
  // Night: the aurora (establishing session).
  { name: '01-aurora-over-the-peaks', shot: 'est_aurora', t: 5.4 },
  { name: '02-relay-tower-aurora', shot: 'est_tower', t: 5.8 },
  // Day one: the helicopter coming in over the forest (story session).
  { name: '03-helicopter-inbound', shot: 'heli_approach', t: 4.5 },
  // Midday over the river and the old footbridge.
  { name: '04-river-footbridge', shot: 'est_river', t: 9.0 },
  // Wildlife (wild session): a cow moose side-on, the grizzly on the ridge meadow.
  { name: '05-moose', shot: 'moose', t: 1.5, cam: beside('_moose', 8, -1, 1.3, 1.3, 38) },
  { name: '06-grizzly', shot: 'bear', t: 1.1, cam: beside('_bear', 8, -1, 0.6, 2.2, 36) },
  // Gameplay with the HUD: the grizzly's bluff charge.
  { name: '07-grizzly-charge-gameplay', shot: 'bear', t: 6.8, hud: true },
  // Dusk: the ranger cabin, the stove lit inside (story session, before checking the snare).
  { name: '08-cabin-at-dusk', shot: 'hare', t: 0.55, cam: `(D) => { const c = D.L('cabin'); const x = c.x + Math.sin(5.4) * 17, z = c.z + Math.cos(5.4) * 17; D.cam(x, D.h(x, z) + 3, z, c.x, D.h(c.x, c.z) + 2.2, c.z, 45); }` },
  // Gameplay with the HUD: lighting the stove, the day's checklist, the weather radio.
  { name: '09-stove-gameplay', shot: 'stove', t: 3.5, hud: true },
  // Day three: the helicopter settles in by the red glow of the flare.
  { name: '10-flare-landing', shot: 'landing', t: 5.0 },
];

const order = JSON.parse(/window\.SHOT_ORDER = (\[[^\]]*\])/.exec(fs.readFileSync(path.join(HERE, 'shots.js'), 'utf8'))[1].replace(/'/g, '"'));
const src = fs.readFileSync(path.join(HERE, 'shots.js'), 'utf8');
const sessionOf = {};
const sessions = [];
for (const n of order) {
  const m = new RegExp(`\\b${n}: \\{\\s*session: '([^']+)'`).exec(src);
  sessionOf[n] = m ? m[1] : 'main';
  if (!sessions.includes(sessionOf[n])) sessions.push(sessionOf[n]);
}

const wanted = STILLS.filter((s) => !only.length || only.some((o) => s.name.startsWith(o) || s.shot === o));
fs.mkdirSync(OUT, { recursive: true });

function toJpg(png, jpg) {
  for (const q of [1, 2, 3, 4, 5, 6, 8]) {
    const r = spawnSync(FFMPEG, ['-y', '-loglevel', 'error', '-i', png, '-qmin', '1', '-q:v', String(q), '-pix_fmt', 'yuvj444p', jpg]);
    if (r.status !== 0) throw new Error(String(r.stderr));
    const size = fs.statSync(jpg).size;
    if (size <= MAX_BYTES) return { q, size };
  }
  return { q: 8, size: fs.statSync(jpg).size };
}

async function run(session) {
  const shots = order.filter((n) => sessionOf[n] === session);
  const mine = wanted.filter((s) => sessionOf[s.shot] === session);
  if (!mine.length) return;
  const last = Math.max(...mine.map((s) => shots.indexOf(s.shot)));
  console.log(`session ${session}: ${shots.slice(0, last + 1).join(', ')}`);
  const rig = await launch({ width: 1920, height: 1280, scale: draft ? 1 : 2 });
  const { page } = rig;
  await page.addScriptTag({ path: path.join(HERE, 'shots.js') });
  await page.evaluate(() => {
    // Hide every overlay but the canvas (toggled per still).
    const st = document.createElement('style');
    st.id = 'still-nohud';
    st.textContent = 'body * { visibility: hidden !important; } canvas { visibility: visible !important; }';
    document.head.append(st);
    // Still camera, applied after the shot's own camera override.
    const r = window.__LT__.renderer;
    const o = r.render.bind(r);
    r.render = (t) => {
      const D = window.D;
      const ov = D.override;
      if (window.__still) D.override = () => { ov?.(); window.__still(); };
      o(t);
      D.override = ov;
    };
  });
  for (const n of shots.slice(0, last + 1)) {
    const t0 = Date.now();
    let frames = 0;
    let done = 0; // frames stepped in this shot
    try {
      frames = await page.evaluate(async (n) => {
      const D = window.D;
      D.noRender = true;
      await window.SHOTS[n].setup?.();
      window.__vt.enable();
      const s = window.SHOTS[n];
      const f0 = window.__vt.frame;
      window.__vt.onFrame = (t, f) => s.frame?.(D, (f - f0 - 1) / 60);
      window.__shotF0 = f0;
      return s.frames ?? 0;
    }, n);
      for (const st of mine.filter((s) => s.shot === n).sort((a, b) => a.t - b.t)) {
        const target = Math.round(st.t * 60);
        const warm = 30;
        await page.evaluate(async ({ k }) => {
          window.D.noRender = true;
          await window.D.advance(k / 60);
        }, { k: Math.max(0, target - warm - done) });
        await page.evaluate(({ cam, prep, hud }) => {
          const D = window.D;
          document.getElementById('still-nohud').disabled = !!hud;
          if (prep) new Function('D', `(${prep})(D)`)(D);
          if (cam) {
            const f = new Function('D', 't', `return (${cam})(D, t)`);
            window.__still = () => {
              f(D, (window.__vt.frame - window.__shotF0 - 1) / 60);
              if (!hud) D.g.hands.root.visible = false;
            };
          } else window.__still = hud ? null : () => { D.g.hands.root.visible = false; };
          D.noRender = false;
        }, { cam: st.cam ?? null, prep: st.prep ?? null, hud: !!st.hud });
        await page.evaluate(async (k) => { await window.D.advance(k / 60); }, Math.min(warm, target - done) || 1);
        done = Math.max(done, target);
        const png = path.join(OUT, `${st.name}.png`);
        await page.screenshot({ path: png, type: 'png', scale: 'device' });
        const px = await page.evaluate(() => { const c = window.__LT__.renderer.renderer.domElement; return [c.width, c.height]; });
        if (px[0] !== rig.width * rig.scale) console.log(`  warning: canvas renders at ${px.join('x')}`);
        const jpg = path.join(OUT, `${st.name}.jpg`);
        const { q, size } = toJpg(png, jpg);
        fs.rmSync(png);
        console.log(`still ${st.name}: q${q} ${(size / 1048576).toFixed(2)} MB`);
        await page.evaluate(() => { window.__still = null; window.D.noRender = true; });
      }
      if (n !== shots[last]) {
        await page.evaluate(async (k) => {
          window.D.noRender = true;
          await window.D.advance(k / 60);
        }, Math.max(0, frames - done));
      }
    } catch (e) {
      console.log(`${n} FAILED: ${String(e.message).split('\n')[0]}`);
    }
    await page.evaluate((n) => {
      window.__vt.onFrame = null;
      window.__still = null;
      window.SHOTS[n].after?.();
      window.D.noRender = false;
    }, n).catch((e) => console.log(`${n} after FAILED: ${e.message}`));
    console.log(`${n} done in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }
  if (rig.errors.length) console.log('page errors:', rig.errors.slice(0, 8));
  await rig.browser.close();
}

const pick = (process.env.SESSIONS ?? '').split(',').filter(Boolean);
await Promise.all(sessions.filter((s) => !pick.length || pick.includes(s)).map((s) => run(s)));
console.log('out', OUT);
