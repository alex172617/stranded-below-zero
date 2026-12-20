// Dev utility: automated end-to-end playthrough of "Whiteout at Caribou Fork".
// Drives the real game through its debug hook (window.__LT__) and the real UI
// buttons, from the main menu to the survival assessment.
//
// Usage: node scripts/playthrough.mjs [route=careful|mixed|risky] [outDir]
//  careful  full winter gear; day 1: stove stocked for the night, snow melted,
//           snares, a snared hare cooked and eaten; day 2: rope handline on the
//           bridge, tower inspection, parts, repair, accurate call, blizzard night
//           in the relay hut; day 3: flare at the Landing Clearing
//  mixed    no hat or gloves, one armload of wood, wades the ford (changes into
//           dry layers), flashlight signal
//  risky    skips the crate, lights the camp stove inside the cabin and
//           sleeps with it burning on the first night (ends Lost)
// Requires the dev server (npm run dev) on http://127.0.0.1:5173/, or URL=...
import { chromium } from '@playwright/test';
import fs from 'node:fs';

const route = process.argv[2] ?? 'careful';
const OUT = process.argv[3] ?? `screenshots/${route}/`;
fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(e.message));
const log = (...a) => console.log('·', ...a);
const shot = (name) => page.screenshot({ path: `${OUT}${name}.png` });
const wait = (ms) => page.waitForTimeout(ms);

await page.goto(process.env.URL ?? 'http://127.0.0.1:5173/');
await page.waitForFunction(() => window.__LT__?.state === 'menu', null, { timeout: 120000 });
await wait(1500);
await shot('00-menu');

// Menu panels toggle open and closed with the same button.
for (const [name, file] of [['How to Play', '00b-howto'], ['Preparedness Checklist', '00c-checklist']]) {
  await page.getByRole('button', { name }).click();
  await wait(500);
  await shot(file);
  await page.getByRole('button', { name }).click();
  await wait(400);
}

// Start through the real menu UI.
await page.getByRole('button', { name: 'New Expedition' }).click();
await wait(300);
await page.fill('.panel input', 'Playthrough');
// The same landscape on every run, so results can be compared (seed label WINTER26).
await page.evaluate(() => { window.__LT__.testMode = true; window.__LT__.testSeed = parseInt('winter26', 36) >>> 0; });
await page.getByRole('button', { name: /Begin/i }).click();
await page.waitForFunction(() => window.__LT__.state === 'intro', null, { timeout: 60000 });
await wait(5000);
await shot('01-intro');
await page.keyboard.press('Space');
await page.waitForFunction(() => window.__LT__.state === 'playing', null, { timeout: 10000 });
await wait(1200);
log('route', route, 'seed', await page.evaluate(() => window.__LT__.seed));

/** Teleport next to an interactable (by id prefix), face it and trigger it. */
async function act(idPrefix, opts = {}) {
  const ok = await page.evaluate(({ idPrefix, opts }) => {
    const g = window.__LT__;
    const it = g.interactions.list.find((i) => i.id.startsWith(idPrefix) && i.enabled());
    if (!it) return `missing ${idPrefix}`;
    if (!opts.stay) {
      const p = it.position;
      const ang = opts.ang ?? 0;
      const d = opts.dist ?? 1.1;
      const x = p.x + Math.sin(ang) * d, z = p.z + Math.cos(ang) * d;
      g.player.spawn(x, z, 0);
      const dx = p.x - x, dz = p.z - z;
      g.player.yaw = Math.atan2(-dx, -dz);
      const eye = g.player.position.y + 1.6;
      g.player.pitch = Math.atan2(p.y - eye, Math.hypot(dx, dz));
    }
    return true;
  }, { idPrefix, opts });
  if (ok !== true) throw new Error(ok);
  await wait(opts.wait ?? 350);
  let prompt = await page.evaluate(() => document.querySelector('.hud .prompt')?.textContent ?? null);
  // Nine pack slots and a weight limit: like a player, drop the least useful thing until it fits.
  for (let tries = 0; tries < 6 && prompt && /pack is full|too heavy/.test(prompt); tries++) {
    log(/too heavy/.test(prompt) ? '  too heavy:' : '  pack full:', await makeRoom());
    await wait(200);
    prompt = await page.evaluate(() => document.querySelector('.hud .prompt')?.textContent ?? null);
  }
  await page.evaluate((idPrefix) => {
    const g = window.__LT__;
    g.interactions.list.find((i) => i.id.startsWith(idPrefix) && i.enabled()).action();
  }, idPrefix);
  await wait(250);
  return prompt;
}
// What each route drops first when the pack is full (never something it still needs).
const DROP_ORDER = ['sparkplug', 'compass', 'handwarmer', 'snare', 'battery', 'kindling', 'greenpoles', 'tablets', 'firekit', 'axe', 'mittens', 'gloves', 'blanket', 'dry-layers', 'firstaid', 'map', 'campstove'];
const KEEP = {
  careful: ['campstove', 'map', 'firstaid'],
  mixed: ['dry-layers', 'map', 'tablets'],
  risky: ['campstove'],
}[route] ?? [];
async function makeRoom() {
  return page.evaluate(([order, keep]) => {
    const g = window.__LT__;
    const inv = g.inventory;
    const id = order.find((i) => inv.has(i) && !inv.wearing(i) && !keep.includes(i));
    if (!id) return 'nothing to drop';
    g.mission.drop(id, inv.count(id));
    return `dropped ${id} (${inv.slotsUsed()}/9, ${inv.weight().toFixed(1)} kg)`;
  }, [DROP_ORDER, KEEP]);
}
const click = async (name) => {
  await page.getByRole('button', { name }).first().click();
  await wait(200);
};
const use = (id) => page.evaluate((id) => window.__LT__.mission.useItem(id), id);
/** Walk (teleport in small steps) along a list of [x,z] points so triggers fire. */
async function walk(points, stepM = 4, msPerStep = 60) {
  for (let i = 1; i < points.length; i++) {
    const [ax, az] = points[i - 1], [bx, bz] = points[i];
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / stepM));
    for (let k = 1; k <= n; k++) {
      await page.evaluate(([x, z, yaw]) => window.__LT__.player.spawn(x, z, yaw), [ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n, Math.atan2(-(bx - ax), -(bz - az))]);
      await wait(msPerStep);
    }
  }
}
const here = () => page.evaluate(() => [window.__LT__.player.position.x, window.__LT__.player.position.z]);
const state = () => page.evaluate(() => {
  const g = window.__LT__;
  const s = g.survival;
  return { state: g.state, clock: g.env.clock(), weather: g.env.condition(), obj: document.querySelector('.objective .text')?.textContent, vitals: `hp ${Math.round(s.health)} heat ${Math.round(s.warmth)} wet ${Math.round(s.wetness)} frost ${Math.round(s.frost)} co ${Math.round(s.co)}`, decisions: g.decisions.records.map((r) => `${r.type}:${r.evaluation.verdict}`) };
});

const L = await page.evaluate(() => Object.fromEntries(window.__LT__.landmarksForTest().map((l) => [l.id, [l.x, l.z]])));

// --- Day 1: the drop. Gear from the crate.
const full = route === 'careful';
if (full) for (const id of ['parka@', 'hat@', 'gloves@', 'flashlight@', 'compass@', 'axe@']) log(id, await act(id));
if (route === 'mixed') for (const id of ['parka@', 'flashlight@', 'compass@']) log(id, await act(id));
await shot('02-lz');

/** Set a snare on hare run `i` (stand beside it and look at it, like a player). */
async function setSnare(i) {
  await page.evaluate((i) => {
    const g = window.__LT__;
    const run = g.mission.bush.runs[i];
    const p = run.pts[Math.floor(run.pts.length / 2)];
    const x = p.x + 1.4, z = p.z;
    g.player.spawn(x, z, Math.atan2(-(p.x - x), -(p.z - z)));
    g.player.pitch = -0.7;
  }, i);
  await wait(400);
  return page.evaluate(() => {
    const g = window.__LT__;
    const it = g.interactions.list.find((x) => x.id === 'hare-run' && x.enabled());
    if (!it) return 'no run in view';
    const p = it.prompt();
    it.action();
    return p;
  });
}
const bridgeEnds = () => page.evaluate(() => { const i = window.__LT__.world.structures.bridgeInfo; return { s: [i.start.x, i.start.z], e: [i.end.x, i.end.z] }; });
/** Cross the river west to east (or back), by the rigged footbridge or by wading the ford. */
async function cross(east) {
  if (full) {
    const b = await bridgeEnds();
    const [from, to] = east ? [b.s, b.e] : [b.e, b.s];
    await walk([await here(), from]);
    await walk([from, to], 0.8, 70);
    await walk([to, [to[0] + (to[0] - from[0]) * 0.3, to[1] + (to[1] - from[1]) * 0.3]], 0.8, 70);
  } else {
    const [a, b] = east ? [[L.ford[0] - 12, L.ford[1]], [L.ford[0] + 20, L.ford[1]]] : [[L.ford[0] + 20, L.ford[1]], [L.ford[0] - 12, L.ford[1]]];
    await walk([await here(), a]);
    // Wade at walking pace (about 1.4 m/s) so the water has its real effect.
    await walk([a, b], 0.7, 500);
  }
  await wait(500);
}
async function panelStep(name) {
  if (await page.getByRole('button', { name }).count()) await click(name);
}

// --- To the cabin
await walk([L.lz, L.cabin.map((v, i) => v + (i ? 9 : 0))]);
await wait(800);
await shot('03-cabin-exterior');
log(await state());

if (route === 'risky') {
  // Rest on the bunk until dark, then light the camp stove inside and sleep with it burning.
  log('campstove', await act('campstove@'));
  const bedPrompt = () => page.evaluate(() => window.__LT__.interactions.list.find((i) => i.id === 'cabin-bed')?.prompt() ?? '');
  for (let i = 0; i < 12 && /^Rest/.test(await bedPrompt()); i++) {
    await act('cabin-bed');
    await wait(1800);
  }
  log('dark', await state());
  // Stand in the middle of the room (between the stove and the bunk).
  await page.evaluate(() => {
    const g = window.__LT__;
    const a = g.interactions.list.find((i) => i.id === 'cabin-stove').position, b = g.interactions.list.find((i) => i.id === 'cabin-bed').position;
    g.player.spawn((a.x + b.x) / 2, (a.z + b.z) / 2, 0);
  });
  await wait(300);
  log('use campstove', await use('water'), await use('campstove'), await page.evaluate(() => window.__LT__.shelterName));
  await wait(400);
  await shot('04-campstove-dialog');
  await click('Light it here, inside');
  await wait(800);
  log('bed', await act('cabin-bed'));
} else {
  // --- Day 1, first things first: the stove, firewood, water; then snares before dark.
  log('notes', await act('cabin-notes'));
  await click('Close');
  for (const id of full ? ['fuse@', 'tablets@', 'food@cabin', 'dry-layers@', 'mittens@', 'blanket@'] : ['fuse@', 'tablets@', 'dry-layers@']) log(id, await act(id));
  log('light stove', await act('cabin-stove'));
  const loads = full ? 4 : 1;
  for (let i = 0; i < loads; i++) log('woodpile', await act('woodpile', { dist: 1.6 }));
  log('drink', await use('water'));
  log('melt', await act('stove-pot'));
  await wait(1500);
  await shot('05-camp');
  await walk([await here(), L.shed]);
  log('snare@', await act('snare@'));
  log('snare', await setSnare(0));
  log('snare', await setSnare(1));
  await walk([await here(), L.cabin]);
  await shot('06-snares-set');
  // Rest until the snares catch something.
  const caught = () => page.evaluate(() => window.__LT__.interactions.list.some((i) => i.id.startsWith('snare-') && /take it/.test(i.prompt())));
  for (let i = 0; i < 8 && !(await caught()); i++) {
    await act('cabin-bed');
    await wait(1800);
  }
  const snareId = await page.evaluate(() => window.__LT__.interactions.list.find((i) => i.id.startsWith('snare-') && /take it/.test(i.prompt()))?.id ?? null);
  log('snare caught', snareId, await state());
  if (snareId) {
    if (await page.evaluate(() => window.__LT__.inventory.noRoom('hare', 1))) log('  make room:', await makeRoom());
    log('take hare', await act(snareId));
    await walk([await here(), L.cabin]);
    log('cook', await act('stove-cook'));
    await wait(1800);
    log('eat', await use('cooked-hare'));
  }
  log('day 1 camp', await state());
  await shot('08-day1-evening');
  // Sleep once it is dark (the bunk rests 30 minutes until then).
  const bedPrompt = () => page.evaluate(() => window.__LT__.interactions.list.find((i) => i.id === 'cabin-bed')?.prompt() ?? '');
  for (let i = 0; i < 12 && /^Rest/.test(await bedPrompt()); i++) {
    await act('cabin-bed');
    await wait(1800);
  }
  log('bed', await act('cabin-bed'));
}
await wait(300);
await shot('09-bed');

if (route !== 'risky') {
  await wait(2500);
  log('day 2', await state(), await page.evaluate(() => [...window.__LT__.mission.completed]));
  await shot('10-day2-morning');
  // --- Day 2, at first light: warm up and eat before the river, then see what the relay needs.
  if (!full) {
    log('food', await act('food@cabin'), await use('food'));
    log('woodpile', await act('woodpile', { dist: 1.6 }));
    const stove = await page.evaluate(() => window.__LT__.interactions.list.find((i) => i.id === 'cabin-stove')?.prompt() ?? '');
    if (/light|add/i.test(stove)) log('stove', await act('cabin-stove'));
    for (let i = 0; i < 6 && (await page.evaluate(() => window.__LT__.survival.warmth)) < 90; i++) {
      await act('cabin-bed');
      await wait(1800);
    }
    log('warmed up', await state());
  }
  await walk([await here(), L.shed]);
  for (const id of full ? ['rope@', 'flare@'] : []) log(id, await act(id));
  await walk([await here(), [L.bridge[0] - 14, L.bridge[1] + 2]]);
  if (full) {
    log('sign', await act('bridge-sign'));
    log('anchor', await act('bridge-anchor'));
    await shot('10b-bridge-rigged');
  }
  await cross(true);
  if (!full) log('dry layers', await use('dry-layers'));
  log('across', await state());
  await walk([await here(), L.tower.map((v, i) => v + (i ? 8 : -8))], 6, 60);
  await wait(1000);
  log('inspect', await act('tower-panel'));
  await wait(500);
  await shot('10c-tower-inspection');
  await click('Step away');
  await wait(400);
  log('inspected', await state());
  // --- The parts: the fuse (already in the pack), a spark plug (shed), fuel (Research Camp)
  await walk([await here(), [L.bridge[0] + 16, L.bridge[1]]], 6, 60);
  await cross(false);
  if (!full) {
    // Wet from the ford: dry off by the stove before the long walk to the camp.
    for (let i = 0; i < 4 && (await page.evaluate(() => window.__LT__.survival.wetness)) > 30; i++) {
      await act('cabin-bed');
      await wait(1800);
    }
    log('dried off', await state());
  }
  await walk([await here(), L.shed]);
  log('plug', await act('sparkplug@'));
  await walk([await here(), L.cabin, [-88, 36], [-102, 12], [-114, -16], [-124, -44], [L.camp[0] - 3, L.camp[1]]], 5, 40);
  log('fuel', await act('fuel@camp-crate'));
  await walk([[L.camp[0] - 3, L.camp[1]], [-124, -44], [-114, -16], [-102, 12], [-88, 36], L.cabin, L.shed], 5, 40);
  await walk([await here(), [L.bridge[0] - 14, L.bridge[1] + 2]]);
  await cross(true);
  await walk([await here(), L.tower.map((v, i) => v + (i ? 8 : -8))], 6, 60);
  log('panel', await act('tower-panel'));
  await shot('11-panel-repair');
  await panelStep('Install the 30A fuse');
  await panelStep('Fit the spark plug');
  await panelStep('Pour in the fuel can');
  await click(/Pull starter cord/);
  await click(/Pull again/);
  await click(/Pull again/);
  await click('Close main breaker');
  await page.locator('.modal.tower .dial button', { hasText: '4' }).click();
  await click('Lock channel');
  await click('Relay Tower 3, east ridge');
  const truth = await page.evaluate(() => { const s = window.__LT__.survival; return { injured: s.health < 70, cold: s.warmth < 50 || s.wetness > 50 || s.frost > 50 }; });
  if (truth.injured) await click('Injured');
  if (truth.cold) await click('Cold and wet');
  if (!truth.injured && !truth.cold) await click('No injuries, warm');
  await click('Request evacuation');
  await shot('12-panel-compose');
  await click('Hold to transmit');
  await wait(400);
  await click('Step away');
  await wait(300);
  log('transmitted', truth, await state(), await page.evaluate(() => window.__LT__.mission.heliPhase));

  // --- The blizzard night in the relay hut (no stove): rest until dusk, then sleep.
  const hutPrompt = () => page.evaluate(() => window.__LT__.interactions.list.find((i) => i.id === 'hut-wait')?.prompt() ?? '');
  for (let i = 0; i < 12 && /^Rest/.test(await hutPrompt()); i++) {
    log('hut rest', await act('hut-wait'));
    await wait(2000);
  }
  await shot('13-blizzard');
  log('blizzard', await state());
  log('hut', await act('hut-wait'));
  await wait(3500);
  log('day 3', await state());
  await shot('14-day3-morning');
  // --- Day 3: the coordinates come over the radio; the crew takes off about 25 minutes later.
  await page.waitForFunction(() => window.__LT__.mission.flags.coordsGiven, null, { timeout: 20000 });
  log('coords', await state());
  log('eat', await use('food'));
  log('wait for takeoff', await page.evaluate(() => { const g = window.__LT__; g.env.skip(26); return g.env.clock(); }));
  await page.waitForFunction(() => window.__LT__.mission.heliPhase === 'inbound', null, { timeout: 30000 });

  // --- Back across the river to the Landing Clearing; fast-forward the ETA, signal
  await walk([await here(), [L.bridge[0] + 16, L.bridge[1]]], 6, 60);
  await cross(false);
  await walk([await here(), L.cabin, L.lz], 6, 60);
  log('at lz', await state());
  await page.evaluate(() => window.__LT__.mission.debugSkipHeli?.());
  await page.waitForFunction(() => window.__LT__.mission.heliPhase === 'circling', null, { timeout: 120000 });
  await wait(1500);
  await shot('15-heli-circling');
  if (route === 'careful') log('flare', await use('flare'));
  else {
    for (let i = 0; i < 6; i++) {
      await page.evaluate(() => window.__LT__.mission.toggleFlashlight());
      await wait(250);
    }
  }
  await page.waitForFunction(() => window.__LT__.mission.heliPhase === 'landed', null, { timeout: 120000 });
  await wait(800);
  await shot('16-heli-landed');
  log('board', await act('heli-board', { dist: 3 }));
}

await page.waitForFunction(() => window.__LT__.state === 'report', null, { timeout: 60000 });
await wait(1200);
await shot('17-report');
const rep = await page.evaluate(() => {
  const r = window.__LT_LAST_REPORT__;
  return { outcome: r.outcome, cause: r.cause, overall: r.overall, scores: r.scores.map((s) => `${s.category}:${s.score}`), decisions: r.records.map((d) => `${d.type}:${d.chosen}:${d.evaluation.verdict}`), objectives: r.objectives, consumed: r.consumed, finalVitals: r.finalVitals, gameEnd: r.gameEnd };
});
console.log(JSON.stringify(rep, null, 1));
await page.mouse.move(720, 600);
for (const [dy, name] of [[1400, '18-report-timeline'], [2200, '19-report-checklist']]) {
  await page.mouse.wheel(0, dy);
  await wait(500);
  await shot(name);
}
console.log('errors:', errors.length ? errors.slice(0, 10) : 'none');
await browser.close();
if (errors.length) process.exitCode = 1;
