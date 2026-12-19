// Dev utility: automated end-to-end playthrough of "Whiteout at Caribou Fork".
// Drives the real game through its debug hook (window.__LT__) and the real UI
// buttons, from the main menu to the survival assessment.
//
// Usage: node scripts/playthrough.mjs [route=careful|mixed|risky] [outDir]
//  careful  full winter gear, stove stocked for the night, snow melted on the
//           stove, rope handline on the bridge, accurate call, flare
//  mixed    no hat or gloves, one armload of wood, eats snow, wades the ford,
//           changes into dry layers, flashlight signal
//  risky    skips the crate, lights the camp stove inside the cabin and
//           sleeps with it burning (ends Lost)
//  sheltered careful start; restarts the generator, hears Dispatch, lives
//           through two more nights at the cabin, waits for the day-4 welfare
//           flight and boards at the landing clearing
//  selfrescue careful start; repairs the snowmachine and rides out the trail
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
  sheltered: ['map', 'campstove'],
  selfrescue: ['map', 'campstove', 'sparkplug'],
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

// --- Landing zone crate
const full = route === 'careful' || route === 'sheltered' || route === 'selfrescue';
if (full) for (const id of ['parka@', 'hat@', 'gloves@', 'flashlight@', 'compass@']) log(id, await act(id));
if (route === 'mixed') for (const id of ['parka@', 'flashlight@', 'compass@']) log(id, await act(id));
await shot('02-lz');

// --- Station Trail to the cabin (leaving the LZ records the gear check; arriving brings the storm)
await walk([L.lz, L.cabin.map((v, i) => v + (i ? 9 : 0))]);
await wait(800);
await shot('03-cabin-exterior');
log(await state());
log('radio', await act('cabin-radio'));
// The broadcast plays, then the station loses power.
await page.waitForFunction(() => window.__LT__.mission.completed.has('broadcast'), null, { timeout: 40000 });
log('after broadcast', await state(), 'power', await page.evaluate(() => window.__LT__.mission.station.power));
await shot('03b-power-out');

if (route === 'risky') {
  log('campstove', await act('campstove@'));
  log('use campstove', await use('water'), await use('water'), await use('campstove'));
  await wait(400);
  await shot('04-campstove-dialog');
  await click('Light it here, inside');
  await wait(4000);
  log(await state());
} else {
  log('notes', await act('cabin-notes'));
  await click('Close');
  for (const id of ['map@', 'fuse@', 'tablets@', 'food@cabin', 'dry-layers@', 'mittens@', 'campstove@', 'blanket@']) log(id, await act(id));
  await shot('05-cabin-interior');
  log('light stove', await act('cabin-stove'));
  const loads = full ? 4 : 1;
  for (let i = 0; i < loads; i++) log('woodpile', await act('woodpile', { dist: 1.6 }));
  await shot('06-woodpile');
  if (full) {
    log('drink', await use('water'), await use('water'));
    log('melt', await act('stove-pot'));
    await wait(1500);
    log('eat', await use('food'));
  } else {
    // Empty the bottle, then eat snow outside.
    for (let i = 0; i < 4; i++) await use('water');
    log('eat snow', await use('eat-snow'));
  }
  await shot('07-hotbar');
}

// --- Wait for the blizzard, then bed down
await page.waitForFunction(() => window.__LT__.env.grounded(), null, { timeout: 60000 });
await wait(full ? 9000 : 3000);
await walk([await here(), L.cabin]);
await shot('08-blizzard');
log('bed', await act('cabin-bed'));
await wait(300);
await shot('09-bed-dialog');
if (route === 'risky') {
  await click('Leave the camp stove burning for extra heat');
} else {
  await click('Sleep until first light');
  await wait(2500);
  log('morning', await state());
  await shot('10-morning');

  if (route === 'careful' || route === 'sheltered') {
    // Chapter 3: the generator: dig out the intake, a plug from the shed, fuel from the old camp, then the radio.
    log('gen', await act('station-gen', { dist: 1.8 }));
    await shot('10b-generator');
    log('gen', await act('station-gen', { dist: 1.8 }));
    await wait(1500);
    log('plug', await act('sparkplug@'));
    log('gen', await act('station-gen', { dist: 1.8 }));
    await wait(1500);
    await walk([L.cabin, [-88, 36], [-102, 12], [-114, -16], [-124, -44], [L.camp[0] - 3, L.camp[1]]], 5, 40);
    log('fuel', await act('fuel@camp-crate'));
    await walk([[L.camp[0] - 3, L.camp[1]], [-124, -44], [-114, -16], [-102, 12], [-88, 36], L.cabin], 5, 40);
    log('gen', await act('station-gen', { dist: 1.8 }));
    log('gen', await act('station-gen', { dist: 1.8 }));
    await page.waitForFunction(() => window.__LT__.mission.station.power, null, { timeout: 10000 });
    log('power back', await state());
    log('radio', await act('cabin-radio'));
    await page.waitForFunction(() => window.__LT__.mission.completed.has('contact'), null, { timeout: 30000 });
    log('contact', await state(), 'flight', await page.evaluate(() => window.__LT__.mission.flightAt));
    await shot('10c-contact');
    // The choice of way out comes up as a decision a few seconds later.
    await page.getByRole('button', { name: route === 'sheltered' ? /Dig in and wait/ : 'Fix the relay and call for rescue' }).waitFor({ timeout: 20000 });
    await shot('10c2-plan');
    await click(route === 'sheltered' ? /Dig in and wait/ : 'Fix the relay and call for rescue');
    log('plan', await page.evaluate(() => window.__LT__.mission.plan));
  }
  if (route === 'sheltered') {
    log('flare', await act('flare@'));
    // The welfare flight is days away: live through each night at the cabin. Firewood
    // comes from the woodpile while it lasts. Past that, and for food, the test hands
    // over what a player would fell, snare or hunt (felling and hunting are tested
    // separately), then rests until dusk and sleeps.
    const takeWood = async () => {
      const fromPile = await act('woodpile', { dist: 1.6 }).then(() => true, () => false);
      if (!fromPile) await page.evaluate(() => window.__LT__.mission.give('firewood', 1, 'test'));
    };
    for (let day = 0; day < 5; day++) {
      const left = await page.evaluate(() => window.__LT__.mission.nightsUntilFlight());
      if (left === 0) break;
      for (let i = 0; i < 2; i++) await takeWood();
      log('stoke', await act('cabin-stove').catch((e) => e.message));
      for (let i = 0; i < 2; i++) await takeWood();
      await page.evaluate(() => window.__LT__.mission.give('cooked-meat', 1, 'test'));
      log('eat', await use('cooked-meat'));
      log('drink', await use('water'));
      log('melt', await act('stove-pot').catch((e) => e.message));
      await wait(1200);
      log('bed', await act('cabin-bed'));
      await wait(300);
      if (day === 0) await shot('10d-rest-dialog');
      const dusk = page.getByRole('button', { name: /Rest until dusk/ });
      if (await dusk.count()) {
        await dusk.click();
        await wait(2000);
        log('bed', await act('cabin-bed'));
        await wait(300);
      }
      await click('Sleep until first light');
      await wait(3000);
      log(`morning ${day + 2}`, await state(), 'nights left', await page.evaluate(() => window.__LT__.mission.nightsUntilFlight()));
    }
    log('bed', await act('cabin-bed'));
    await wait(300);
    await shot('10e-wait-dialog');
    await click(/Stay put and wait/);
    await wait(2500);
    await page.waitForFunction(() => window.__LT__.mission.heliPhase === 'inbound', null, { timeout: 30000 });
    log('welfare flight', await state());
    await walk([L.cabin, ...[[-86, 76], [-110, 104], [-136, 133]], L.lz], 5, 60);
    await page.evaluate(() => window.__LT__.mission.debugSkipHeli?.());
    await page.waitForFunction(() => window.__LT__.mission.heliPhase === 'circling', null, { timeout: 120000 });
    await wait(1500);
    await shot('15-heli-circling-lz');
    log('flare', await use('flare'));
    await page.waitForFunction(() => window.__LT__.mission.heliPhase === 'landed', null, { timeout: 120000 });
    await wait(800);
    await shot('16-heli-landed-lz');
    log('board', await act('heli-board', { dist: 3 }));
  } else if (route === 'selfrescue') {
    log('plug', await act('sparkplug@'));
    await walk([L.cabin, [-88, 36], [-102, 12], [-114, -16], [-124, -44], [L.camp[0] - 3, L.camp[1]]], 5, 60);
    log('fuel', await act('fuel@camp-crate'));
    for (let i = 0; i < 4; i++) {
      log('sled', await act('sled', { dist: 2 }));
      await wait(1600);
    }
    await shot('11-sled-running');
    // The machine will not go out in the dark: wait for daylight (as a player would).
    log('wait for light', await page.evaluate(() => { const g = window.__LT__; let n = 0; while (g.env.lightLevel() === 'dark' && n < 12) { g.env.skip(15); n++; } return g.env.clock(); }));
    await wait(500);
    log('sled', await act('sled', { dist: 2.4, ang: 1.4 }));
    await wait(300);
    await shot('11b-ride-dialog');
    await click('Ride out');
    await wait(500);
    // Drive: hold W and steer toward each trail point.
    const trail = [[-144, -81], [-158, -87], [-172, -92], [-184, -97], [-194, -100]];
    await page.keyboard.down('KeyW');
    let shotTaken = false;
    for (let t = 0; t < 400 && (await page.evaluate(() => window.__LT__.state)) === 'playing'; t++) {
      const info = await page.evaluate((trail) => {
        const g = window.__LT__;
        const p = g.player.position;
        const v = g.player.vehicle;
        if (!v) return null;
        let target = trail[trail.length - 1];
        for (const q of trail) if (Math.hypot(q[0] - p.x, q[1] - p.z) > 8 && q[0] < p.x + 2) { target = q; break; }
        const want = Math.atan2(-(target[0] - p.x), -(target[1] - p.z));
        const d = ((want - v.heading + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
        v.heading += d * 0.15;
        g.player.yaw += d * 0.15;
        return { x: p.x.toFixed(1), z: p.z.toFixed(1), speed: v.speed.toFixed(1) };
      }, trail);
      if (t % 10 === 0) log('ride', info);
      if (!shotTaken && t === 30) { await shot('12-riding'); shotTaken = true; }
      await wait(100);
    }
    await page.keyboard.up('KeyW');
  }

  if (route === 'careful' || route === 'mixed') {
  // The relay hut generator is dry: the last can of fuel from the old camp goes up the ridge.
  log('fuel for the relay', await act(route === 'careful' ? 'fuel@camp-table' : 'fuel@camp-crate'));
  if (route === 'careful') {
    for (const id of ['rope@', 'battery@', 'flare@', 'handwarmer@']) log(id, await act(id));
    await walk([L.shed, [L.bridge[0] - 14, L.bridge[1] + 2]]);
    log('sign', await act('bridge-sign'));
    log('anchor', await act('bridge-anchor'));
    await shot('11-bridge-rigged');
    const b = await page.evaluate(() => { const i = window.__LT__.world.structures.bridgeInfo; return { s: [i.start.x, i.start.z], e: [i.end.x, i.end.z] }; });
    await walk([b.s, b.e], 0.8, 70);
    await walk([b.e, [b.e[0] + (b.e[0] - b.s[0]) * 0.3, b.e[1] + (b.e[1] - b.s[1]) * 0.3]], 0.8, 70);
  } else {
    await walk([L.cabin, [L.ford[0] - 12, L.ford[1]]], 4, 60);
    // Wade at walking pace (about 1.4 m/s) so the water has its real effect.
    await walk([[L.ford[0] - 12, L.ford[1]], [L.ford[0] + 20, L.ford[1]]], 0.7, 500);
    await wait(500);
    log('after ford', await state());
    log('dry layers', await use('dry-layers'));
  }
  await wait(600);
  log(await state());
  await shot('12-across-river');

  // --- Tower
  await walk([await here(), L.tower.map((v, i) => v + (i ? 8 : -8))], 6, 60);
  await wait(1000);
  await shot('13-tower');
  log('panel', await act('tower-panel'));
  await click('Install 30A fuse');
  await click('Pour in the fuel can');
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
  await shot('14-panel-compose');
  await click('Hold to transmit');
  await wait(400);
  await click('Step away');
  await wait(300);
  log('truth', truth, await state());
  // The weather holds the flight until tomorrow: get through a second night in the relay hut.
  const phase = await page.evaluate(() => window.__LT__.mission.heliPhase);
  log('after transmit', phase);
  if (phase === 'grounded') {
    await wait(1000);
    log('hut', await act('hut-wait'));
    await wait(300);
    const rest = await page.evaluate(() => [...document.querySelectorAll('.modal button')].map((b) => b.textContent));
    log('rest options', rest);
    if (rest.some((t) => /Rest until dusk/.test(t))) {
      await click(/Rest until dusk/);
      await wait(2000);
      log('hut', await act('hut-wait'));
      await wait(300);
    }
    await shot('14b-second-night');
    await click('Sleep until first light');
    await wait(3000);
    log('second morning', await state());
    // The crew takes off about 20 game minutes after first light.
    log('wait for takeoff', await page.evaluate(() => { const g = window.__LT__; g.env.skip(21); return g.env.clock(); }));
  }
  await page.waitForFunction(() => window.__LT__.mission.heliPhase === 'inbound', null, { timeout: 30000 });

  // --- Meadow, fast-forward the ETA, signal
  await walk([L.tower, L.meadow], 6, 60);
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
