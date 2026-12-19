// Dev utility: checks that placed objects sit on the ground or on what is under them.
// Usage: URL=http://127.0.0.1:5173/ node scripts/placement-check.mjs [seed,seed,...]
// SELFTEST=1 lifts the rifle off its rack first: the check must then report it.
// Exits with code 1 if anything floats or is buried out of sight.
//
// Checks, per seed:
//  - every item pickup and the woodpile, as whole models: something within 3 cm under them;
//  - every structure part: connected, through parts it touches, to one that reaches the
//    ground (a wall on a floor on a foundation; a sign board on its post);
//  - every structure mesh: not entirely under the ground (hidden, or the ground poking through);
//  - every tree trunk: its base reaches the lowest ground around it.
import { chromium } from '@playwright/test';

const seeds = (process.argv[2] ?? '12345,777,1359845758').split(',').map(Number);
const url = process.env.URL ?? 'http://127.0.0.1:5173/';
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal'] });
let problems = 0;
for (const seed of seeds) {
  const page = await browser.newPage({ viewport: { width: 800, height: 500 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForFunction(() => window.__LT__?.state === 'menu', null, { timeout: 180000 });
  await page.evaluate(async (s) => {
    const g = window.__LT__;
    g.testMode = true;
    await g.startExpedition(s);
    await new Promise((r) => setTimeout(r, 300));
    g.skipIntro();
  }, seed);
  await page.waitForFunction(() => window.__LT__.state === 'playing');
  await page.waitForTimeout(1500);
  const found = await page.evaluate(async (selftest) => {
    const g = window.__LT__;
    // SELFTEST=1: lift the rifle 5 cm off its rack; the check must report it.
    if (selftest) {
      const it = g.interactions.list.find((i) => i.id === 'rifle@cabin-rifle');
      if (it?.object) { it.object.position.y += 0.05; it.object.updateMatrixWorld(true); }
    }
    const T = await import('/node_modules/.vite/deps/three.js').catch(() => null);
    if (!T) return [{ what: 'setup', note: 'three.js module not reachable (run against the dev server)' }];
    const W = g.world;
    const ground = (x, z) => W.groundHeight(x, z);
    const items = g.scene.getObjectByName('items');
    const S = W.structures.group;
    const out = [];
    const ids = new Map(g.interactions.list.filter((i) => i.object).map((i) => [i.object, i.id]));
    const isPart = (o, root) => { for (let p = o; p; p = p.parent) if (p === root) return true; return false; };
    const visible = (o) => { for (let p = o; p; p = p.parent) if (!p.visible) return false; return true; };
    const footprint = (b) => [[0.5, 0.5], [0.35, 0.35], [0.65, 0.35], [0.35, 0.65], [0.65, 0.65]].map(([fx, fz]) => [b.min.x + (b.max.x - b.min.x) * fx, b.min.z + (b.max.z - b.min.z) * fz]);
    // Items: a dense grid over the footprint, so narrow supports (a rifle on two
    // rack pegs) are found; the gap is the smallest anywhere under the item.
    const grid = (b) => {
      const pts = [];
      // About every 1.5 cm along both sides (a long item gets more samples along its length).
      const nx = Math.min(60, Math.max(4, Math.ceil((b.max.x - b.min.x) / 0.015)));
      const nz = Math.min(60, Math.max(4, Math.ceil((b.max.z - b.min.z) / 0.015)));
      for (let i = 0; i <= nx; i++) for (let j = 0; j <= nz; j++) pts.push([b.min.x + (b.max.x - b.min.x) * (0.05 + 0.9 * i / nx), b.min.z + (b.max.z - b.min.z) * (0.05 + 0.9 * j / nz)]);
      return pts;
    };
    const supportGap = (o, b, roots) => {
      // Per column: the item's own underside there (a ray up into it), then what
      // is under that point. An item shaped like a rifle rests on two pegs while
      // its butt hangs lower beside them, so the box's bottom is not the contact.
      let best = Infinity;
      for (const [x, z] of grid(b)) {
        const up = new T.Raycaster(new T.Vector3(x, b.min.y - 0.01, z), new T.Vector3(0, 1, 0), 0, b.max.y - b.min.y + 0.02);
        const under = up.intersectObject(o, true).find((h) => visible(h.object));
        if (!under) continue;
        const y = under.point.y;
        let top = ground(x, z);
        const rc = new T.Raycaster(new T.Vector3(x, y + 0.002, z), new T.Vector3(0, -1, 0), 0, 3);
        for (const h of rc.intersectObjects(roots, true)) {
          if (isPart(h.object, o) || !visible(h.object)) continue;
          top = Math.max(top, h.point.y);
          break;
        }
        best = Math.min(best, y - top);
      }
      return best;
    };
    // 1. Item models as a whole.
    for (const c of items.children) {
      if (c.isLight || !visible(c)) continue;
      const b = new T.Box3().setFromObject(c);
      if (b.isEmpty()) continue;
      const gap = supportGap(c, b, [S, items]);
      if (gap > 0.03) out.push({ what: 'item', name: ids.get(c) ?? c.name ?? 'item', x: b.min.x, z: b.min.z, gap });
    }
    // 2 + 3. Structure meshes. Parts that touch form clusters (a wall on a floor, a
    // board on a post, bracing on a leg); every cluster must reach the ground somewhere.
    S.updateWorldMatrix(true, true);
    const parts = [];
    S.traverse((o) => {
      if (!o.isMesh || o.isInstancedMesh || !visible(o)) return;
      const b = new T.Box3().setFromObject(o);
      if (b.isEmpty()) return;
      const gs = footprint(b).map(([x, z]) => ground(x, z));
      const cx = (b.min.x + b.max.x) / 2;
      const cz = (b.min.z + b.max.z) / 2;
      if (b.max.y < Math.min(...gs) - 0.02) out.push({ what: 'buried', name: o.name || o.geometry.type, x: cx, z: cz, gap: b.max.y - Math.min(...gs) });
      parts.push({ o, b, cx, cz, grounded: b.min.y - Math.max(...gs) <= 0.04, seen: false });
    });
    const touch = (a, c) => a.b.min.x <= c.b.max.x + 0.03 && c.b.min.x <= a.b.max.x + 0.03 && a.b.min.y <= c.b.max.y + 0.03 && c.b.min.y <= a.b.max.y + 0.03 && a.b.min.z <= c.b.max.z + 0.03 && c.b.min.z <= a.b.max.z + 0.03;
    const queue = parts.filter((p) => p.grounded);
    for (const p of queue) p.seen = true;
    while (queue.length) {
      const p = queue.pop();
      for (const q of parts) if (!q.seen && touch(p, q)) { q.seen = true; queue.push(q); }
    }
    for (const p of parts) if (!p.seen) out.push({ what: 'floating', name: p.o.name || p.o.geometry.type, x: p.cx, z: p.cz, gap: p.b.min.y - ground(p.cx, p.cz) });
    // 4. Tree trunks.
    let trees = 0;
    for (const t of W.forest.trees) {
      const src = W.forest.impostorSources.find((s) => s.species === t.species);
      if (!src) continue;
      const pos = src.model.trunk.attributes.position;
      let miny = Infinity;
      for (let i = 0; i < pos.count; i++) miny = Math.min(miny, pos.getY(i));
      const r = 0.4 * t.scale;
      let gmin = Infinity;
      for (let k = 0; k < 8; k++) gmin = Math.min(gmin, ground(t.x + Math.cos(k * 0.785) * r, t.z + Math.sin(k * 0.785) * r));
      if (t.y + miny * t.scale - gmin > 0.03) trees++;
    }
    if (trees) out.push({ what: 'trees', name: `${trees} trunks`, x: 0, z: 0, gap: 0 });
    return out;
  }, !!process.env.SELFTEST);
  for (const f of found) console.log(`seed ${seed}  ${f.what.padEnd(8)} ${String(f.name).padEnd(28)} @${f.x.toFixed(1)},${f.z.toFixed(1)}  gap ${f.gap.toFixed(3)} m${f.note ? '  ' + f.note : ''}`);
  if (errors.length) console.log(`seed ${seed}  page errors:`, errors);
  console.log(`seed ${seed}: ${found.length ? found.length + ' problem(s)' : 'all placed objects sit on something'}`);
  problems += found.length + errors.length;
  await page.close();
}
await browser.close();
process.exit(problems ? 1 : 0);
