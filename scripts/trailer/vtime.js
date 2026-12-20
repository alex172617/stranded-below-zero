// Virtual time for frame-exact recording (trailer tooling only; injected by Playwright
// before the game's scripts, never shipped).
//
// Every clock the game reads (performance.now, Date.now, requestAnimationFrame,
// setTimeout/setInterval) runs on one continuous timeline, now(). Off (the default),
// now() follows real time and frames come from the browser. On, time stands still
// between frames: window.__vt.step() advances exactly 1/60 s, runs the timers that
// fell due, steps every CSS animation and transition by the same amount, then runs
// the animation-frame callbacks (the game renders one frame). The recorder captures
// the page after each step, so the video is smooth however slow each frame is.
(() => {
  const RP = performance.now.bind(performance);
  const RDateNow = Date.now.bind(Date);
  const rRAF = window.requestAnimationFrame.bind(window);
  const rCAF = window.cancelAnimationFrame.bind(window);
  const rSI = window.setInterval.bind(window);
  const dateOffset = RDateNow() - RP();
  const FRAME = 1000 / 60;
  const S = {
    on: false,
    base: 0, // now() when the last switch to real time happened
    realAt: RP(), // real clock at that moment
    vt: 0, // now() while virtual
    raf: new Map(), // id -> callback (virtual mode)
    rafId: 1e9,
    timers: new Map(), // id -> { due, cb, args, every }
    tid: 1,
    frame: 0,
    anims: new Set(),
    onFrame: null, // optional director hook, called before the frame's callbacks
  };
  S.base = RP();
  const now = () => (S.on ? S.vt : S.base + (RP() - S.realAt));

  performance.now = () => now();
  Date.now = () => Math.round(dateOffset + now());

  const realPending = new Map(); // real rAF id -> callback, so enable() can take them over
  window.requestAnimationFrame = (cb) => {
    if (!S.on) {
      const id = rRAF(() => {
        realPending.delete(id);
        cb(now());
      });
      realPending.set(id, cb);
      return id;
    }
    const id = S.rafId++;
    S.raf.set(id, cb);
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    if (S.raf.has(id)) S.raf.delete(id);
    else {
      realPending.delete(id);
      rCAF(id);
    }
  };

  // Timers always live on the virtual timeline, so a delay means the same game time
  // whether frames are real or stepped.
  const addTimer = (cb, delay, args, every) => {
    const id = S.tid++;
    const d = Math.max(0, Number(delay) || 0);
    S.timers.set(id, { due: now() + d, cb, args, every: every ? Math.max(1, d) : 0 });
    return id;
  };
  window.setTimeout = (cb, delay, ...args) => addTimer(cb, delay, args, false);
  window.setInterval = (cb, delay, ...args) => addTimer(cb, delay, args, true);
  window.clearTimeout = window.clearInterval = (id) => void S.timers.delete(id);
  const runTimers = () => {
    const t = now();
    for (let guard = 0; guard < 1000; guard++) {
      let best = null;
      for (const [id, tm] of S.timers) if (tm.due <= t && (!best || tm.due < best[1].due)) best = [id, tm];
      if (!best) return;
      const [id, tm] = best;
      if (tm.every) tm.due += tm.every;
      else S.timers.delete(id);
      try {
        typeof tm.cb === 'function' ? tm.cb(...tm.args) : 0;
      } catch (e) {
        console.error(e);
      }
    }
  };
  rSI(() => !S.on && runTimers(), 4);

  const stepAnimations = (dt) => {
    // Flush styles first, so CSS transitions started by the last frame exist (inside a
    // fast-forward loop the browser would otherwise not create them until later).
    void document.documentElement.offsetHeight;
    for (const el of document.querySelectorAll('.fade, .hud, .title-card, .notices > *, .captions > *, .guide')) void getComputedStyle(el).opacity;
    for (const a of document.getAnimations()) {
      if (!S.anims.has(a)) {
        S.anims.add(a);
        a.pause();
      }
      const end = a.effect?.getComputedTiming().endTime ?? 0;
      const ct = (Number(a.currentTime) || 0) + dt;
      if (Number.isFinite(end) && ct >= end) {
        S.anims.delete(a);
        try {
          a.finish();
        } catch {
          a.currentTime = end;
        }
      } else a.currentTime = ct;
    }
  };

  window.__vt = {
    get on() {
      return S.on;
    },
    get frame() {
      return S.frame;
    },
    /** Debug: queued frame callbacks (virtual, real). */
    get queued() {
      return [S.raf.size, realPending.size];
    },
    now,
    set onFrame(f) {
      S.onFrame = f;
    },
    enable() {
      if (S.on) return;
      S.vt = now();
      S.on = true;
      // Frame callbacks already queued with the browser move to the virtual queue (under
      // the same ids), or a synchronous fast-forward would never see them.
      for (const [id, cb] of realPending) {
        rCAF(id);
        S.raf.set(id, cb);
      }
      realPending.clear();
    },
    disable() {
      if (!S.on) return;
      S.base = S.vt;
      S.realAt = RP();
      S.on = false;
      for (const a of S.anims) a.play();
      S.anims.clear();
      const pending = [...S.raf.values()];
      S.raf.clear();
      for (const cb of pending) rRAF(() => cb(now()));
    },
    /** One frame of 1/60 s (virtual mode only). */
    step() {
      if (!S.on) throw new Error('virtual time is off');
      S.vt += FRAME;
      S.frame++;
      runTimers();
      stepAnimations(FRAME);
      if (S.onFrame) S.onFrame(S.vt / 1000, S.frame);
      const cbs = [...S.raf.values()];
      S.raf.clear();
      for (const cb of cbs) cb(S.vt);
    },
  };
})();
