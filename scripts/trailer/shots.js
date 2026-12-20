// Trailer shots (dev tooling only; evaluated in the page by record.mjs, never shipped).
// Each shot: { session, frames, setup?(D) (async, runs before capture), frame?(D, t) (each
// frame, t = seconds since the shot started), after?(D) }. Sessions run in order in one
// browser each; shots within a session run in order on one continuous game.
(() => {
  const G = () => window.__LT__;
  const V = () => window.__vt;
  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, k) => a + (b - a) * k;
  const smooth = (k) => {
    k = clamp(k, 0, 1);
    return k * k * (3 - 2 * k);
  };
  /** Gentle ease in and out (slower ends than smoothstep). */
  const ease = (k) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(k, 0, 1));
  const angDiff = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
  /** One real task (not a timer: timers run on virtual time). */
  const tick = () =>
    new Promise((res) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => res();
      ch.port2.postMessage(0);
    });

  const D = {
    clamp, lerp, smooth, ease, angDiff,
    get g() {
      return G();
    },
    h: (x, z) => G().world.hf.height(x, z),
    L(id) {
      const l = G().landmarksForTest().find((m) => m.id === id);
      return { x: l.x, z: l.z };
    },
    /** Camera override applied just before the scene renders (null: the game's own camera). */
    override: null,
    /**
     * Steps virtual time without capturing (deterministic fast-forward). Each frame
     * yields a real task, so promise continuations and loaders run between frames
     * just as they do while capturing.
     */
    async advance(seconds) {
      V().enable();
      const n = Math.round(seconds * 60);
      for (let i = 0; i < n; i++) {
        V().step();
        await tick();
      }
    },
    /** Advance until cond() holds (checked every frame), at most maxSeconds. */
    async advanceUntil(cond, maxSeconds = 60) {
      V().enable();
      for (let i = 0; i < maxSeconds * 60; i++) {
        if (cond()) return true;
        V().step();
        await tick();
      }
      return cond();
    },
    /** Free camera: no game logic moves the camera; the HUD and hands are hidden. */
    cine(on = true) {
      const g = G();
      if (on) {
        g.state = 'cine';
        g.hud.show(false);
      } else {
        g.state = 'playing';
        g.hud.show(true);
      }
    },
    cam(px, py, pz, lx, ly, lz, fov = 50) {
      const c = G().camera;
      c.position.set(px, py, pz);
      if (Math.abs(c.fov - fov) > 1e-4) {
        c.fov = fov;
        c.updateProjectionMatrix();
      }
      c.lookAt(lx, ly, lz);
    },
    /** Catmull-Rom through keyframes [[x, y, z], ...] at k in 0..1 (uniform). */
    path(pts, k) {
      const n = pts.length - 1;
      const f = clamp(k, 0, 1) * n;
      const i = Math.min(n - 1, Math.floor(f));
      const u = f - i;
      const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(n, i + 2)];
      const out = [];
      for (let a = 0; a < 3; a++) {
        const v0 = p0[a], v1 = p1[a], v2 = p2[a], v3 = p3[a];
        out.push(0.5 * (2 * v1 + (-v0 + v2) * u + (2 * v0 - 5 * v1 + 4 * v2 - v3) * u * u + (-v0 + 3 * v1 - 3 * v2 + v3) * u * u * u));
      }
      return out;
    },
    /** Yaw and pitch that look from the player's eye at a world point. */
    faceAngles(x, y, z) {
      const g = G();
      const p = g.player.position;
      const eye = p.y + 1.62;
      const dx = x - p.x, dz = z - p.z;
      return { yaw: Math.atan2(-dx, -dz), pitch: Math.atan2(y - eye, Math.hypot(dx, dz)) };
    },
    /** Turns the player's view toward (yaw, pitch) with critically damped smoothing. */
    look(yaw, pitch, rate = 3, dt = 1 / 60) {
      const pl = G().player;
      const k = 1 - Math.exp(-rate * dt);
      pl.yaw += angDiff(pl.yaw, yaw) * k;
      pl.pitch += (pitch - pl.pitch) * k;
    },
    keys(...codes) {
      const ks = G().input.keys;
      for (const c of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft', 'KeyC', 'MouseRight']) ks.delete(c);
      for (const c of codes) ks.add(c);
    },
    press(code) {
      G().input.pressed.add(code);
    },
    /** Teleports the player (feet on the ground) facing yaw, with a pitch. */
    place(x, z, yaw, pitch = 0) {
      const pl = G().player;
      pl.spawn(x, z, yaw);
      pl.pitch = pitch;
    },
    interact(idPrefix) {
      const it = G().interactions.list.find((i) => i.id.startsWith(idPrefix) && i.enabled());
      if (!it) throw new Error(`no interaction ${idPrefix}`);
      it.action();
      return it;
    },
    interactionPos(idPrefix) {
      const it = G().interactions.list.find((i) => i.id.startsWith(idPrefix) && i.enabled());
      return it ? it.position.clone() : null;
    },
    clickButton(re) {
      const b = [...document.querySelectorAll('.modal button, .panel button')].find((x) => (re instanceof RegExp ? re.test(x.textContent) : x.textContent.includes(re)));
      if (!b) throw new Error(`no button ${re}`);
      b.click();
    },
    /**
     * First-person walk along a polyline [[x, z], ...]: holds W and steers toward a point
     * `ahead` metres further along the path. Returns true at the end (and lets go of W).
     */
    walk(pts, { ahead = 5, pitch = -0.04, rate = 2.2, sprint = false, stopAt = 0.8 } = {}) {
      const g = G();
      const p = g.player.position;
      // Nearest segment, then the look-ahead point.
      let best = 0, bd = 1e9, bu = 0;
      for (let i = 0; i < pts.length - 1; i++) {
        const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
        const vx = bx - ax, vz = bz - az;
        const L2 = vx * vx + vz * vz;
        const u = clamp(((p.x - ax) * vx + (p.z - az) * vz) / L2, 0, 1);
        const d = Math.hypot(ax + vx * u - p.x, az + vz * u - p.z);
        if (d < bd) [bd, best, bu] = [d, i, u];
      }
      let rem = ahead, i = best, u = bu, tx = 0, tz = 0;
      for (;;) {
        const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
        const L = Math.hypot(bx - ax, bz - az);
        const left = L * (1 - u);
        if (rem <= left || i === pts.length - 2) {
          const f = Math.min(1, u + rem / L);
          tx = ax + (bx - ax) * f;
          tz = az + (bz - az) * f;
          break;
        }
        rem -= left;
        i++;
        u = 0;
      }
      const end = pts[pts.length - 1];
      const done = Math.hypot(end[0] - p.x, end[1] - p.z) < stopAt;
      D.keys(...(done ? [] : sprint ? ['KeyW', 'ShiftLeft'] : ['KeyW']));
      D.look(Math.atan2(-(tx - p.x), -(tz - p.z)), pitch, rate);
      return done;
    },
    /** Stands `dist` metres from a point, on the side toward `from` (x, z), facing it. */
    standNear(pos, dist, fromX, fromZ, pitchOffset = 0) {
      const dx = fromX - pos.x, dz = fromZ - pos.z;
      const L = Math.hypot(dx, dz) || 1;
      const x = pos.x + (dx / L) * dist, z = pos.z + (dz / L) * dist;
      D.place(x, z, Math.atan2(-(pos.x - x), -(pos.z - z)));
      const a = D.faceAngles(pos.x, pos.y, pos.z);
      G().player.pitch = a.pitch + pitchOffset;
      return a;
    },
    /** Like a player stepping up to it: teleport next to an interaction, face it, use it. */
    act(idPrefix, { dist = 1.1, ang = 0, from = null } = {}) {
      const g = G();
      const it = g.interactions.list.find((i) => i.id.startsWith(idPrefix) && i.enabled());
      if (!it) throw new Error(`no interaction ${idPrefix}`);
      const p = it.position;
      let x = p.x + Math.sin(ang) * dist, z = p.z + Math.cos(ang) * dist;
      if (from) {
        const L = Math.hypot(from[0] - p.x, from[1] - p.z) || 1;
        x = p.x + ((from[0] - p.x) / L) * dist;
        z = p.z + ((from[1] - p.z) / L) * dist;
      }
      D.place(x, z, Math.atan2(-(p.x - x), -(p.z - z)));
      g.player.pitch = D.faceAngles(p.x, p.y, p.z).pitch;
      const item = idPrefix.includes('@') ? idPrefix.split('@')[0] : null;
      const before = item ? g.inventory.count(item) : 0;
      it.action();
      if (item && !g.inventory.wearing(item) && g.inventory.count(item) <= before) throw new Error(`could not take ${idPrefix}: ${it.prompt?.()}`);
    },
    /** Teleports along a polyline in short steps (so proximity triggers fire), without capturing. */
    async hop(pts, step = 4) {
      const g = G();
      for (let i = 1; i < pts.length; i++) {
        const [ax, az] = pts[i - 1], [bx, bz] = pts[i];
        const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / step));
        for (let k = 1; k <= n; k++) {
          g.player.spawn(ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n, Math.atan2(-(bx - ax), -(bz - az)));
          await D.advance(1 / 20);
        }
      }
    },
    give(id, n = 1) {
      const inv = G().inventory;
      if (inv.count(id) < n) inv.add(id, n - inv.count(id), 'world');
    },
    /** Hold a yaw/pitch toward a world point, damped. */
    aimAt(x, y, z, rate = 2, dyaw = 0, dpitch = 0) {
      const a = D.faceAngles(x, y, z);
      D.look(a.yaw + dyaw, a.pitch + dpitch, rate);
    },
    /** Recording only: keep the player healthy so long fast-forwards do not end the run. */
    heal() {
      const s = G().survival;
      Object.assign(s, { health: 100, energy: Math.max(s.energy, 75), hydration: Math.max(s.hydration, 75), warmth: Math.max(s.warmth, 85), wetness: 0, frost: 0, stamina: 100 });
    },
    /** Drops everything but the listed items (out of shot). */
    lighten(keep) {
      const inv = G().inventory;
      const ids = [...inv.items.keys()].filter((id) => inv.count(id) > 0);
      for (const id of ids) if (!keep.includes(id) && !inv.wearing?.(id)) D.drop(id);
    },
    /** A standing spot `dist` m from (x, z) with the fewest trunks in the line of sight. */
    clearSpot(x, z, dist, prefer = 0) {
      const bush = G().mission.bush;
      let best = null, bs = 1e9;
      for (let k = 0; k < 24; k++) {
        const ang = prefer + (k * Math.PI) / 12;
        const px = x + Math.sin(ang) * dist, pz = z + Math.cos(ang) * dist;
        let s = Math.abs(angDiff(ang, prefer)) * 0.3;
        for (let f = 0.1; f < 0.95; f += 0.06) s += bush.treesNear(px + (x - px) * f, pz + (z - pz) * f, 1.6).length;
        s += bush.treesNear(px, pz, 2.5).length * 2;
        if (s < bs) [bs, best] = [s, [px, pz]];
      }
      return best;
    },
    /** The yaw (player convention) from (x, z) with the fewest trunks along `len` m, avoiding `avoid` yaws. */
    openYaw(x, z, len, avoid = []) {
      const bush = G().mission.bush;
      let best = 0, bs = 1e9;
      for (let k = 0; k < 36; k++) {
        const yaw = (k * Math.PI) / 18;
        if (avoid.some((a) => Math.abs(angDiff(a, yaw)) < 1.0)) continue;
        const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
        let s = 0;
        for (let d = 4; d <= len; d += 3) s += bush.treesNear(x + fx * d, z + fz * d, 2.5).length * (d < len * 0.6 ? 2 : 1);
        // Terrain must not hide an animal standing at the far end (or at 60% of it).
        const e0 = D.h(x, z) + 1.62;
        for (const end of [len, len * 0.6]) {
          const e1 = D.h(x + fx * end, z + fz * end) + 0.9;
          for (let f = 0.05; f < 1; f += 0.05) {
            if (D.h(x + fx * end * f, z + fz * end * f) + 0.25 > e0 + (e1 - e0) * f) { s += 100; break; }
          }
        }
        // Prefer level ground toward it.
        s += Math.abs(D.h(x + fx * len, z + fz * len) - D.h(x, z)) * 0.5;
        if (s < bs) [bs, best] = [s, yaw];
      }
      return best;
    },
    drop(id, n) {
      const inv = G().inventory;
      if (inv.has(id)) G().mission.drop(id, n ?? inv.count(id));
    },
    cabin() {
      return G().world.structures.shelters.find((s) => s.name === 'cabin');
    },
    silence() {
      const g = G();
      g.mission?.cancelMessages();
      g.hud.clearCaptions();
    },
  };
  window.D = D;

  // Apply the camera override just before rendering.
  const r = G().renderer;
  if (!r.__trailerPatched) {
    const orig = r.render.bind(r);
    r.render = (t) => {
      if (D.override) D.override();
      if (D.noRender) return;
      orig(t);
    };
    r.__trailerPatched = true;
  }

  const SEED = parseInt('winter26', 36) >>> 0;

  /* ===================================================== Session 1: establishing */
  const est = {
    async setup1() {
      const g = G();
      await g.startExpedition(SEED);
      await new Promise((res) => setTimeout(res, 300));
      g.skipIntro();
      await new Promise((res) => setTimeout(res, 1500));
      D.silence();
      D.cine(true);
    },
  };

  window.SHOTS = {
    // Aurora sweeping down onto the north-west peaks, over the forest from the ridge.
    est_aurora: {
      session: 'est',
      frames: 330,
      async setup() {
        await est.setup1();
        const g = G();
        g.heli.root.visible = false;
        g.env.time = 60; // 01:00
        g.env.setPreset('clear', true);
        await D.advance(1);
      },
      frame(D, t) {
        const k = ease(t / 5.5);
        const x = lerp(129, 121, k), z = lerp(42, 30, k);
        D.silence();
        G().heli.root.visible = false;
        D.cam(x, D.h(x, z) + lerp(3.2, 4.6, k), z, lerp(-250, -262, k), lerp(168, 176, k), lerp(-250, -232, k), 62);
      },
    },
    // The relay tower under the aurora (night of the transmission).
    est_tower: {
      session: 'est',
      frames: 360,
      async setup() {
        const g = G();
        g.env.time = 60;
        g.env.setPreset('clear', true);
        await D.advance(0.5);
      },
      frame(D, t) {
        const k = ease(t / 6);
        D.silence();
        G().heli.root.visible = false;
        const x = lerp(175, 171.5, k), z = lerp(-121, -125, k);
        const tp = [154.2, 46.7, -141.2];
        const y = lerp(D.h(175, -121), D.h(171.5, -125), k) + 2.0;
        D.cam(x, y, z, 152, tp[1] + lerp(15, 18, k), -146, 60);
      },
    },
    // Low winter sun through the old burn: a slow push between the snags.
    est_forest: {
      session: 'est',
      frames: 300,
      async setup() {
        const g = G();
        g.env.time = 15.1 * 60;
        g.env.setPreset('clear', true);
        await D.advance(0.5);
      },
      frame(D, t) {
        const k = ease(t / 5);
        const x = -60, z = lerp(121, 135, k);
        D.silence();
        G().heli.root.visible = false;
        D.cam(x, D.h(x, z) + 1.9, z, lerp(-66, -54, k), 6, 400, 48);
      },
    },
    // Up the river toward the peaks.
    est_valley: {
      session: 'est',
      frames: 300,
      async setup() {
        const g = G();
        g.env.time = 15.0 * 60;
        g.env.setPreset('clear', true);
        await D.advance(0.5);
      },
      frame(D, t) {
        const k = ease(t / 5);
        const z = lerp(262, 236, k);
        D.silence();
        G().heli.root.visible = false;
        D.cam(0, D.h(0, z) + lerp(38, 32, k), z, lerp(0, -12, k), lerp(0, 8, k), -200, 50);
      },
    },

    /* =================================================== Session 2: the story */
    // The helicopter coming in over the forest, seen from the clearing.
    heli_approach: {
      session: 'story',
      frames: 360,
      async setup() {
        const g = G();
        await g.startExpedition(SEED);
        g.screens.setLetterbox(false);
        await D.advance(2.0);
      },
      frame(D, t) {
        const g = G();
        g.screens.setLetterbox(false);
        const H = g.heli.root;
        const yaw = H.rotation.y;
        const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
        const rx = Math.cos(yaw), rz = -Math.sin(yaw);
        // Alongside on the right and a little behind, easing forward to let it pass.
        const side = lerp(30, 24, ease(t / 6)), back = lerp(22, 4, ease(t / 6));
        let wx = H.position.x + rx * side - fx * back;
        let wz = H.position.z + rz * side - fz * back;
        let wy = Math.max(H.position.y - 5, D.h(wx, wz) + 22);
        if (!D._c) D._c = { x: wx, y: wy, z: wz };
        const k = 1 - Math.exp(-2.5 / 60);
        D._c.x += (wx - D._c.x) * k;
        D._c.y += (wy - D._c.y) * k;
        D._c.z += (wz - D._c.z) * k;
        const c = D._c, p = H.position;
        D.override = () => D.cam(c.x, c.y, c.z, p.x, p.y + 0.8, p.z, 42);
      },
      after() {
        D.override = null;
        D._c = null;
      },
    },
    // The seat view as it settles into the clearing (the game's own intro camera).
    heli_seat: {
      session: 'story',
      frames: 300,
      async setup() {
        await D.advance(3.0);
      },
      frame() {
        G().screens.setLetterbox(false);
      },
    },
    // On the ground: the crate ahead, the helicopter lifting away beyond it, the title.
    deploy: {
      session: 'story',
      frames: 630,
      async setup() {
        const g = G();
        await D.advanceUntil(() => g.state === 'playing', 10);
        await D.advance(2.0);
        D._yaw0 = g.player.yaw;
      },
      frame(D, t) {
        const g = G();
        const H = g.heli.root.position;
        const a = D.faceAngles(H.x, H.y + 1, H.z);
        // Watch it lift and climb away over the trees; the view settles as it goes.
        const k = smooth(t / 1.5) * (1 - 0.6 * smooth((t - 7) / 3));
        D.look(lerp(D._yaw0, a.yaw, k), lerp(-0.05, Math.min(0.45, a.pitch), k), 2.0);
      },
    },
    // At the crate: the parka, then the gloves (the game looks at your hands as they go on).
    gear: {
      session: 'story',
      frames: 240,
      async setup() {
        const g = G();
        const p = D.interactionPos('parka@');
        const lz = D.L('lz');
        D.standNear(p, 1.25, lz.x + 6, lz.z - 5, 0.05);
        D._p = p;
        await D.advance(0.3);
      },
      frame(D, t) {
        const a = D.faceAngles(D._p.x, D._p.y, D._p.z);
        D.look(a.yaw, a.pitch + 0.1 * smooth((t - 3) / 1), 3);
        if (Math.abs(t - 0.6) < 0.009) D.interact('parka@');
        if (Math.abs(t - 0.9) < 0.009) D.interact('hat@');
        if (Math.abs(t - 2.4) < 0.009) D.interact('gloves@');
        if (Math.abs(t - 3.0) < 0.009) {
          D.interact('flashlight@');
          D.interact('compass@');
          D.interact('axe@');
        }
      },
      after() {
        D.keys();
      },
    },
    // The Station Trail: red-taped lath stakes through the spruce, long low shadows.
    trail: {
      session: 'story',
      frames: 420,
      async setup() {
        D.place(-125, 124, Math.atan2(-(-110 + 125), -(104 - 124)), -0.04);
        await D.advance(0.3);
      },
      frame(D) {
        D.walk([[-125, 124], [-122, 120], [-110, 104], [-98, 92], [-86, 76], [-72, 62]], { ahead: 7 });
      },
      after() {
        D.keys();
      },
    },
    // The ranger cabin comes into view at the end of the trail.
    cabin_arrive: {
      session: 'story',
      frames: 270,
      async setup() {
        D.place(-91, 82, Math.atan2(-(-86 + 91), -(76 - 82)), -0.02);
        await D.advance(0.3);
      },
      frame(D) {
        D.walk([[-91, 82], [-86, 76], [-78, 68], [-74, 63]], { ahead: 6, pitch: 0.0, rate: 1.8 });
      },
      after() {
        D.keys();
      },
    },
    // Inside: lighting the stove.
    stove: {
      session: 'story',
      frames: 270,
      async setup() {
        const c = D.cabin();
        const p = D.interactionPos('cabin-stove');
        D.standNear(p, 2.0, c.x, c.z, 0.12);
        D._p = p;
        await D.advance(0.3);
      },
      frame(D, t) {
        const a = D.faceAngles(D._p.x, D._p.y, D._p.z);
        D.look(a.yaw, a.pitch - 0.05 + 0.08 * ease(t / 4.5), 3);
        if (Math.abs(t - 0.8) < 0.009) D.interact('cabin-stove');
      },
    },
    // The emergency broadcast on the station radio.
    broadcast1: {
      session: 'story',
      frames: 330,
      async setup() {
        const c = D.cabin();
        const p = D.interactionPos('cabin-radio');
        D.standNear(p, 2.3, c.x, c.z, 0.12);
        D._p = p;
        D.interact('cabin-radio');
        await D.advance(0.2);
      },
      frame(D, t) {
        const a = D.faceAngles(D._p.x, D._p.y, D._p.z);
        D.look(a.yaw + 0.06 * Math.sin(t * 0.4), a.pitch + 0.04, 2);
      },
    },
    // "Your pickup is cancelled"... and the station goes dark.
    broadcast2: {
      session: 'story',
      frames: 480,
      async setup() {
        await D.advance(6.4);
      },
      frame(D, t) {
        const a = D.faceAngles(D._p.x, D._p.y, D._p.z);
        D.look(a.yaw - 0.04 * Math.sin(t * 0.35), a.pitch + 0.1, 2);
      },
    },
    // (setup) Stock the cabin for the night, then let the storm come in.
    prep_night: {
      session: 'story',
      frames: 0,
      async setup() {
        const g = G();
        await D.advanceUntil(() => g.mission.completed.has('broadcast'), 30);
        await D.advance(3);
        D.silence();
        for (const id of ['map@', 'fuse@', 'food@cabin']) D.act(id);
        D.drop('compass');
        D.act('woodpile', { dist: 1.6 });
        D.act('cabin-stove', { from: [D.cabin().x, D.cabin().z], dist: 1.4 });
        D.act('woodpile', { dist: 1.6 });
        D.act('cabin-stove', { from: [D.cabin().x, D.cabin().z], dist: 1.4 });
        D.act('woodpile', { dist: 1.6 });
        // Into the evening: dusk, and the full blizzard.
        const to = 16 * 60 + 10 - g.env.time;
        if (to > 0) {
          g.env.skip(to);
          g.mission.passTime(to / 60);
        }
        await D.advance(1);
        D.silence();
      },
    },
    // Out into the blizzard with the flashlight, to the woodpile.
    blizzard: {
      session: 'story',
      frames: 330,
      async setup() {
        const g = G();
        const w = D.interactionPos('woodpile');
        const c = D.cabin();
        // Start between the cabin and the woodpile, a few metres out, facing the pile.
        const dx = w.x - c.x, dz = w.z - c.z, L = Math.hypot(dx, dz);
        const sx = w.x - (dx / L) * 7, sz = w.z - (dz / L) * 7;
        D.place(sx, sz, Math.atan2(-(w.x - sx), -(w.z - sz)), -0.1);
        D._w = [sx, sz, w];
        if (!g.inventory.flashlightOn) g.toggleTool('flashlight');
        await D.advance(0.5);
      },
      frame(D, t) {
        const [sx, sz, w] = D._w;
        if (t < 4.6) D.walk([[sx, sz], [w.x, w.z]], { ahead: 4, pitch: -0.05, rate: 1.6, stopAt: 2.6 });
        else {
          D.keys();
          const a = D.faceAngles(w.x, w.y, w.z);
          D.look(a.yaw + 0.6, 0.02, 1.2);
        }
      },
      after() {
        D.keys();
        const g = G();
        if (g.inventory.flashlightOn) g.toggleTool('flashlight');
      },
    },
    // Night in the cabin: the stove glowing, bedding down.
    bed: {
      session: 'story',
      frames: 330,
      async setup() {
        const g = G();
        const c = D.cabin();
        D.act('cabin-stove', { from: [c.x, c.z], dist: 1.4 });
        const b = D.interactionPos('cabin-bed');
        D.standNear(b, 2.3, c.x, c.z, 0.3);
        D._b = b;
        D.silence();
        await D.advance(0.5);
      },
      frame(D, t) {
        const a = D.faceAngles(D._b.x, D._b.y, D._b.z);
        D.look(a.yaw, a.pitch + 0.3, 2);
        if (Math.abs(t - 0.8) < 0.009) D.interact('cabin-bed');
        if (Math.abs(t - 4.0) < 0.009) D.clickButton('Sleep until first light');
      },
    },
    // Morning: the generator, dug out, a new plug, fuel from the old camp, and it starts.
    generator: {
      session: 'story',
      frames: 240,
      async setup() {
        const g = G();
        await D.advance(3);
        D.silence();
        D.act('station-gen', { dist: 1.8 });
        D.act('station-gen', { dist: 1.8 });
        await D.advance(2);
        D.act('sparkplug@');
        D.act('station-gen', { dist: 1.8 });
        await D.advance(2);
        D.drop('axe'); // picked up again below, after the fuel is poured
        D.act('fuel@camp-crate');
        D.act('station-gen', { dist: 1.8 });
        await D.advance(2);
        D.silence();
        const gp = D.interactionPos('station-gen');
        const c = D.cabin();
        D.standNear(gp, 2.4, gp.x + 1, gp.z + 3, 0.12);
        D._gp = gp;
        await D.advance(0.5);
      },
      frame(D, t) {
        const a = D.faceAngles(D._gp.x, D._gp.y, D._gp.z);
        D.look(a.yaw, a.pitch + 0.12, 2);
        if (Math.abs(t - 1.0) < 0.009) D.interact('station-gen');
      },
    },
    // The radio again: Dispatch can be heard, but cannot hear you.
    dispatch: {
      session: 'story',
      frames: 360,
      async setup() {
        const g = G();
        await D.advanceUntil(() => g.mission.station.power, 10);
        await D.advance(1);
        const c = D.cabin();
        const p = D.interactionPos('cabin-radio');
        D.standNear(p, 2.2, c.x, c.z, 0.1);
        D._p = p;
        D.silence();
        D.interact('cabin-radio');
        await D.advance(10.2);
      },
      frame(D, t) {
        const a = D.faceAngles(D._p.x, D._p.y, D._p.z);
        D.look(a.yaw + 0.05 * Math.sin(t * 0.5), a.pitch + 0.1, 2);
      },
    },
    // The map, with the player and the objective marked.
    map: {
      session: 'story',
      frames: 210,
      async setup() {
        const g = G();
        await D.advance(4);
        // Day two, past midday: low sun.
        const to = 12 * 60 + 15 - (g.env.time % 1440);
        if (to > 0) {
          g.env.skip(to);
          g.mission.passTime(to / 60);
        }
        D.heal();
        D.lighten(['water', 'flashlight', 'axe', 'fuse', 'map']);
        D.silence();
        D.place(-70, 40, 2.6, 0);
        await D.advance(0.5);
      },
      frame(D, t) {
        if (Math.abs(t - 0.3) < 0.009) G().openMap();
      },
      after() {
        G().modals.close();
      },
    },
    // Day two: fell a standing dead spruce for firewood, paced.
    fell: {
      session: 'story',
      frames: 720,
      async setup() {
        const g = G();
        await D.advance(0.5);
        if (G().modals.current) G().modals.close();
        D.give('axe');
        D.silence();
        // The tall snag south of the station.
        const tx = -59.8, tz = 42.0;
        D._tree = [tx, tz];
        const fx = -66, fz = 38;
        const L = Math.hypot(fx - tx, fz - tz);
        const x = tx + ((fx - tx) / L) * 1.7, z = tz + ((fz - tz) / L) * 1.7;
        D.place(x, z, Math.atan2(-(tx - x), -(tz - z)), 0);
        G().player.pitch = D.faceAngles(tx, D.h(tx, tz) + 1.4, tz).pitch;
        await D.advance(0.6);
        D.heal();
      },
      frame(D, t) {
        const [tx, tz] = D._tree;
        const g = G();
        if (t < 0.6) D.aimAt(tx, D.h(tx, tz) + 1.4, tz, 8);
        else if (t < 3.2) D.aimAt(tx, D.h(tx, tz) + 1.4 + 2.0 * smooth((t - 2.4) / 0.8), tz, 2.5);
        if (Math.abs(t - 0.5) < 0.009) D.interact('tree-work');
        if (Math.abs(t - 2.2) < 0.009) D.clickButton('Open the parka and pace yourself');
        if (t > 3.2) {
          // Follow the trunk as it goes over.
          D.aimAt(tx, D.h(tx, tz) + 1.4, tz, 1.5, 0, 0.35 - 0.3 * smooth((t - 4.5) / 2.5));
        }
      },
    },
    // Green poles for a fire base, then the campfire.
    fire: {
      session: 'story',
      frames: 420,
      async setup() {
        const g = G();
        await D.advanceUntil(() => !g.modals.current && g.state === 'playing', 20);
        await D.advance(1.5);
        D.heal();
        D.lighten(['water', 'flashlight', 'axe', 'fuse', 'firewood', 'kindling']);
        D.give('firekit');
        D.give('kindling');
        D.give('firewood');
        D.give('greenpoles');
        D.silence();
        // Open ground near the felled snag.
        const bush = g.mission.bush;
        let spot = null;
        for (let r = 0; r < 30 && !spot; r += 2) for (let k = 0; k < 12 && !spot; k++) {
          const x = -64 + Math.sin(k * 0.52) * r, z = 36 + Math.cos(k * 0.52) * r;
          const yaw = 2.3, fx = x - Math.sin(yaw) * 1.5, fz = z - Math.cos(yaw) * 1.5;
          if (!bush.treesNear(x, z, 2.5).length && !bush.treesNear(fx, fz, 3).length) spot = [x, z, yaw];
        }
        D.place(spot[0], spot[1], spot[2], -0.42);
        await D.advance(0.5);
      },
      frame(D, t) {
        const g = G();
        if (Math.abs(t - 0.4) < 0.009) D._msg = g.mission.useItem('firekit');
        if (Math.abs(t - 2.4) < 0.009) {
          if (!document.querySelector('.modal button')) throw new Error('fire: ' + D._msg);
          D.clickButton('Lay the pole base, then light it');
        }
        if (t > 4.2) {
          const f = g.mission.bush.fires[g.mission.bush.fires.length - 1];
          if (f) D.aimAt(f.pos.x, f.pos.y + 0.2, f.pos.z, 1.2, 0, 0.05 * Math.sin(t * 0.4));
        }
      },
    },
    // Rig a handline at the old bridge and cross.
    bridge: {
      session: 'story',
      frames: 420,
      async setup() {
        const g = G();
        await D.advance(1);
        D.heal();
        D.lighten(['water', 'flashlight', 'fuse']);
        for (const id of ['rope@', 'flare@']) D.act(id);
        D.act('fuel@camp-table');
        D.drop('compass');
        await D.advance(1);
        const B = D.L('bridge');
        await D.hop([[-18, 14], [B.x - 14, B.z + 2]]);
        D.act('bridge-sign');
        await D.advance(1);
        D.act('bridge-anchor');
        await D.advanceUntil(() => !g.modals.current && g.state === 'playing', 20);
        await D.advance(1.5);
        D.silence();
        const i = g.world.structures.bridgeInfo;
        D._b = { s: [i.start.x, i.start.z], e: [i.end.x, i.end.z] };
        const s = D._b.s, e = D._b.e;
        const ux = (e[0] - s[0]), uz = (e[1] - s[1]);
        const L = Math.hypot(ux, uz);
        D.place(s[0] - (ux / L) * 2.5, s[1] - (uz / L) * 2.5, Math.atan2(-ux, -uz), -0.05);
        await D.advance(0.3);
      },
      frame(D, t) {
        const { s, e } = D._b;
        const ux = (e[0] - s[0]), uz = (e[1] - s[1]);
        G().input.keys.delete('ShiftLeft');
        D.walk([[s[0] - ux * 0.1, s[1] - uz * 0.1], [e[0] + ux * 0.4, e[1] + uz * 0.4]], { ahead: 6, pitch: -0.12 + 0.04 * Math.sin(t * 0.7), rate: 2 });
      },
      after() {
        D.keys();
      },
    },
    // The relay tower: the climb up the ridge to it.
    tower_walk: {
      session: 'story',
      frames: 360,
      async setup() {
        const g = G();
        await D.advance(1);
        await D.hop([[G().player.position.x, G().player.position.z], [104, -96], [94, -110], [112, -122], [132, -130], [140, -133]], 6);
        D.heal();
        D.silence();
        D._p = [[132, -130], [150, -138]];
        D.place(134, -131, Math.atan2(-(150 - 134), -(-138 + 131)), 0.1);
        await D.advance(0.4);
      },
      frame(D, t) {
        D.walk(D._p, { ahead: 8, pitch: 0, rate: 1.6, stopAt: 5 });
        const tp = D.interactionPos('tower-panel');
        if (tp) D.aimAt(tp.x, tp.y + 10, tp.z, 2.5);
      },
      after() {
        D.keys();
      },
    },
    // The panel: fuse, fuel, pull-start, breaker, channel, message.
    panel: {
      session: 'story',
      frames: 900,
      async setup() {
        const g = G();
        await D.hop([[G().player.position.x, G().player.position.z], [146, -138]], 3);
        D.silence();
        const p = D.interactionPos('tower-panel');
        D.standNear(p, 1.3, p.x - 3, p.z + 2, 0);
        await D.advance(0.5);
        D.interact('tower-panel');
        await D.advance(0.5);
      },
      frame(D, t) {
        const step = (at, fn) => Math.abs(t - at) < 0.009 && fn();
        step(0.8, () => D.clickButton('Install 30A fuse'));
        step(1.9, () => D.clickButton('Pour in the fuel can'));
        step(3.0, () => D.clickButton(/Pull starter cord/));
        step(3.9, () => D.clickButton(/Pull again/));
        step(4.8, () => D.clickButton(/Pull again/));
        step(6.0, () => D.clickButton('Close main breaker'));
        step(7.0, () => [...document.querySelectorAll('.modal.tower .dial button')].find((b) => b.textContent.trim() === '4').click());
        step(8.0, () => D.clickButton('Lock channel'));
        step(9.0, () => D.clickButton('Relay Tower 3, east ridge'));
        step(9.9, () => {
          const s = G().survival;
          const inj = s.health < 70, cold = s.warmth < 50 || s.wetness > 50 || s.frost > 50;
          if (inj) D.clickButton('Injured');
          if (cold) D.clickButton('Cold and wet');
          if (!inj && !cold) D.clickButton('No injuries, warm');
        });
        step(10.9, () => D.clickButton('Request evacuation'));
        step(12.4, () => D.clickButton('Hold to transmit'));
      },
    },
    // (setup) Step away; the second night in the relay hut; the morning; the crew takes off.
    night2: {
      session: 'story',
      frames: 0,
      async setup() {
        const g = G();
        await D.advance(2);
        D.heal();
        try { D.clickButton('Step away'); } catch {}
        await D.advance(1);
        if (g.mission.heliPhase === 'grounded') {
          D.interact('hut-wait');
          await D.advance(0.5);
          try { D.clickButton(/Rest until dusk/); await D.advance(2.5); D.interact('hut-wait'); await D.advance(0.5); } catch {}
          D.clickButton('Sleep until first light');
          await D.advanceUntil(() => g.state === 'playing' && !g.modals.current, 30);
          await D.advance(3);
          g.env.skip(21);
        }
        await D.advanceUntil(() => g.mission.heliPhase === 'inbound', 60);
        D.silence();
      },
    },
    // Ridge Meadow: the helicopter comes over, the flare goes up.
    flare: {
      session: 'story',
      frames: 600,
      async setup() {
        const g = G();
        const M = D.L('meadow');
        await D.hop([[G().player.position.x, G().player.position.z], [M.x, M.z]], 8);
        D.heal();
        g.mission.debugSkipHeli?.();
        await D.advanceUntil(() => g.mission.heliPhase === 'circling', 120);
        await D.advance(1);
        D.silence();
      },
      frame(D, t) {
        const g = G();
        const hp = g.heli.root.position;
        D.aimAt(hp.x, hp.y, hp.z, t < 3 ? 2 : 1.4, 0, t > 3 && t < 6 ? -0.05 : 0);
        if (Math.abs(t - 2.5) < 0.009) g.mission.useItem('flare');
      },
    },
    // It lands in the meadow.
    landing: {
      session: 'story',
      frames: 480,
      async setup() {},
      frame(D, t) {
        const hp = G().heli.root.position;
        D.aimAt(hp.x, hp.y + 1, hp.z, 1.5);
      },
    },
    // Board, and the game's own outro: lift-off, pull back, fade.
    outro: {
      session: 'story',
      frames: 720,
      async setup() {
        const g = G();
        await D.advanceUntil(() => g.mission.heliPhase === 'landed', 90);
        D.silence();
        const p = D.interactionPos('heli-board');
        if (!p) throw new Error(`heli ${g.mission.heliPhase}, state ${g.state}, at ${G().player.position.toArray().map((v) => v.toFixed(0))}`);
        D.standNear(p, 3, G().player.position.x, G().player.position.z, 0);
        await D.advance(0.3);
      },
      frame(D, t) {
        if (Math.abs(t - 0.6) < 0.009) D.interact('heli-board');
      },
    },
    /* =========================================== Session 3: wildlife (fresh game, midday) */
    // A moose in the clearing: crowded, it stops feeding, lays its ears back and walks toward you;
    // then it charges, pulls up short and stamps (a bluff), and you back away.
    moose: {
      session: 'wild',
      frames: 600,
      async setup() {
        const g = G();
        await g.startExpedition(SEED);
        await new Promise((res) => setTimeout(res, 300));
        g.skipIntro();
        await D.advanceUntil(() => g.state === 'playing', 20);
        // Let the helicopter leave and the title fade.
        await D.advance(16);
        for (const id of ['parka@', 'hat@', 'gloves@']) D.interact(id);
        await D.advance(4);
        // Recording only: no field-guide cards over the wildlife shots.
        g.mission.fieldGuide = () => {};
        g.hud.guideEl.classList.add('hidden');
        g.env.time = 11 * 60 + 30;
        g.env.setPreset('clear', true);
        await D.advance(1);
        D.silence();
        const m = g.mission.wild.animals.find((a) => a.kind === 'moose');
        D._moose = m;
        // Recording only: bring it to the open landing-zone clearing, in good light.
        const lz = D.L('lz');
        m.pos.set(lz.x - 6, D.h(lz.x - 6, lz.z + 4), lz.z + 4);
        m.home = m.pos.clone();
        m.target = null;
        m.mode = 'graze';
        m.crowd = 0;
        D.heal();
        // 16 m out, with a clear line of sight, side-on to it.
        const [x, z] = D.clearSpot(m.pos.x, m.pos.z, 16, Math.atan2(-136 - m.pos.x, 133 - m.pos.z));
        D._lzView = [x, z, Math.atan2(-(m.pos.x - x), -(m.pos.z - z))];
        D.place(x, z, D._lzView[2], 0);
        m.yaw = Math.atan2(x - m.pos.x, z - m.pos.z) + 1.2;
        await D.advance(0.1);
        D.silence();
      },
      frame(D, t) {
        const g = G();
        const m = D._moose;
        const W = g.mission.wild;
        const d = Math.hypot(m.pos.x - g.player.position.x, m.pos.z - g.player.position.z);
        // Recording only: this charge is one of the bluffs.
        if (m.mode === 'charge' && !D._bluffSet) { W.moose.bluff = true; W.moose.stopAt = 4.2; D._bluffSet = true; }
        if (m.mode !== 'charge' && !D._bluffSet && d > 8.5) D.keys('KeyW');
        else if (D._bluffSet && m.mode === 'alert' && W.moose.stampT <= 0) D.keys('KeyS');
        else D.keys();
        D.aimAt(m.pos.x, m.pos.y + 1.7, m.pos.z, 3);
      },
      after() {
        D.keys();
        D._bluffSet = false;
        const m = D._moose;
        m.mode = 'graze';
        m.crowd = 0;
        m.pos.set(m.pos.x - 60, 0, m.pos.z + 40);
        m.home = m.pos.clone();
        m.target = null;
      },
    },
    // The station rifle: load, scope, a shot behind the shoulder of a caribou; the band runs.
    rifle: {
      session: 'wild',
      frames: 600,
      async setup() {
        const g = G();
        D.give('rifle');
        D.give('ammo', 3);
        const herd = g.mission.wild.animals.filter((a) => a.kind === 'caribou');
        // The landing clearing, facing the way with the clearest ground (and terrain line of sight) for 50 m.
        const lz = D.L('lz');
        const x = lz.x, z = lz.z;
        const yaw0 = D.openYaw(x, z, 52);
        D.place(x, z, yaw0, 0);
        D.heal();
        const fx = -Math.sin(yaw0), fz = -Math.cos(yaw0);
        // Recording only: the band grazing just beyond the distance that spooks them, broadside.
        for (const h of g.mission.wild.herds ?? []) { h.fleeTo = null; h.t = 0; }
        herd.forEach((a, i) => {
          const along = 48 + (i % 3) * 3, side = (i - 2.5) * 3.2;
          const px = x + fx * along - fz * side, pz = z + fz * along + fx * side;
          a.pos.set(px, D.h(px, pz), pz);
          a.home = a.pos.clone();
          a.target = null;
          a.mode = 'graze';
          a.timer = 30;
          a.yaw = yaw0 + Math.PI / 2 + (i % 2 ? 0.2 : -0.2);
        });
        D._c = herd[2];
        g.hud.guideEl.classList.add('hidden');
        const v = g.mission.wild.hitShape(herd[2]).vital;
        const a = D.faceAngles(v.x, v.y, v.z);
        g.player.yaw = a.yaw;
        g.player.pitch = a.pitch;
        D.silence();
        if (!g.mission.hunt.carried) g.mission.hunt.toggle();
        await D.advance(1);
        D.silence();
      },
      frame(D, t) {
        const g = G();
        const c = D._c;
        if (Math.abs(t - 0.3) < 0.009) D.press('KeyR');
        const breath = t > 4.6 && t < 6.6;
        if (t > 2.9 && t < 7.2) D.keys('MouseRight', ...(breath ? ['ShiftLeft'] : []));
        else D.keys();
        if (t < 6.4) {
          // Aim behind the shoulder, correcting for the rifle's sway the way a steady shooter does.
          const v = g.mission.wild.hitShape(c).vital;
          const a = D.faceAngles(v.x, v.y, v.z);
          const off = g.player.viewOffset;
          D.look(a.yaw - off.yaw, a.pitch - off.pitch, t > 4 ? 10 : 2.5);
        }
        if (Math.abs(t - 6.4) < 0.009) D.press('MouseLeft');
      },
      after() {
        D.keys();
        const g = G();
        if (g.mission.hunt.carried) g.mission.hunt.toggle();
      },
    },
    // A grizzly, up in winter: it rushes you, stops a few feet short, turns away. You hold your ground.
    bear: {
      session: 'wild',
      frames: 660,
      async setup() {
        const g = G();
        const b = g.mission.wild.animals.find((a) => a.kind === 'grizzly');
        D._bear = b;
        D.heal();
        await D.advance(0.5);
        // Recording only: the bear out on the open meadow, 24 m away, digging at the snow.
        const M = D.L('meadow');
        const x = M.x, z = M.z;
        const yaw0 = D.openYaw(x, z, 28);
        const bx = x - Math.sin(yaw0) * 24, bz = z - Math.cos(yaw0) * 24;
        b.pos.set(bx, D.h(bx, bz), bz);
        b.home = b.pos.clone();
        b.target = null;
        b.mode = 'graze';
        b.timer = 30;
        b.yaw = Math.atan2(x - bx, z - bz) - 1.0;
        D._bearView = [x, z, Math.atan2(-(bx - x), -(bz - z))];
        D.place(x, z, D._bearView[2], 0);
        D.silence();
        await D.advance(0.1);
      },
      frame(D, t) {
        const g = G();
        const b = D._bear;
        const W = g.mission.wild;
        const p = g.player.position;
        const d = Math.hypot(b.pos.x - p.x, b.pos.z - p.z);
        if (b.mode === 'bluff' && !D._stopSet) { W.bear.stopAt = 3.0; D._stopSet = true; }
        // Walk on until it notices and comes; then stand still; once it has turned away, back off slowly.
        if (b.mode === 'alert' && !W.bear.bluffed && t > 1.2) D.keys('KeyW');
        else if (W.bear.bluffed && b.mode === 'alert' && t > 7.5) D.keys('KeyS');
        else D.keys();
        D.aimAt(b.pos.x, b.pos.y + 0.9, b.pos.z, d < 6 ? 5 : 3);
      },
      after() {
        D.keys();
        D._stopSet = false;
      },
    },
    // It comes again and makes contact: you are down. You play dead; it sniffs at you and leaves.
    bear_down: {
      session: 'wild',
      frames: 720,
      async setup() {
        const g = G();
        const b = D._bear;
        const W = g.mission.wild;
        D.heal();
        // Recording only: the same meadow, the bear 22 m away and already charging.
        const [x, z] = D._bearView;
        const yaw0 = D.openYaw(x, z, 26, []);
        const bx = x - Math.sin(yaw0) * 22, bz = z - Math.cos(yaw0) * 22;
        b.pos.set(bx, D.h(bx, bz), bz);
        b.vel = 0;
        b.target = null;
        b.yaw = Math.atan2(x - bx, z - bz);
        D.place(x, z, Math.atan2(-(bx - x), -(bz - z)), 0);
        W.bear.recorded = true;
        b.mode = 'alert';
        b.timer = 0;
        await D.advance(0.05);
        D.silence();
        W.startCharge(b);
        D._t = { down: -1 };
      },
      frame(D, t) {
        const g = G();
        const b = D._bear;
        const W = g.mission.wild;
        if (W.downed && D._t.down < 0) D._t.down = t;
        const td = D._t.down < 0 ? -1 : t - D._t.down;
        // Down: a moment of struggle, then flat and still (C) until it has gone.
        if (td > 0.7) D.keys('KeyC');
        else D.keys();
        if (td < 0) D.aimAt(b.pos.x, b.pos.y + 0.9, b.pos.z, 4);
        else D.aimAt(b.pos.x, b.pos.y + 0.8, b.pos.z, td < 0.4 ? 8 : 2.5, 0, b.mode === 'leave' ? -0.1 : 0.05);
        g.survival.health = Math.max(g.survival.health, 40);
      },
      after() {
        D.keys();
        const g = G();
        g.mission.wild.downed = null;
        D.heal();
      },
    },
  };
  window.SHOT_ORDER = ['est_aurora', 'est_forest', 'est_valley', 'est_tower', 'heli_approach', 'heli_seat', 'deploy', 'gear', 'trail', 'cabin_arrive', 'stove', 'broadcast1', 'broadcast2', 'prep_night', 'blizzard', 'bed', 'generator', 'dispatch', 'map', 'fell', 'fire', 'bridge', 'tower_walk', 'panel', 'night2', 'flare', 'landing', 'outro', 'moose', 'rifle', 'bear', 'bear_down'];
})();
