/**
 * Procedural audio built entirely with the Web Audio API: no recorded assets,
 * so there are no licensing concerns. Ambience (wind, rain, river, birds,
 * stove), effects (footsteps by surface, thunder, radio, UI, helicopter,
 * breathing) and a quiet generative music bed, each on its own bus.
 */
import type { Surface } from '../world/Terrain';

type Bus = 'ambience' | 'effects' | 'music';

export class AudioEngine {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private buses = {} as Record<Bus, GainNode>;
  private white!: AudioBuffer;
  private pink!: AudioBuffer;
  private brown!: AudioBuffer;
  // continuous layers
  private wind!: { g: GainNode; f: BiquadFilterNode; leaves: GainNode; whistle: GainNode; wf: BiquadFilterNode };
  private rain!: { g: GainNode; f: BiquadFilterNode; roof: GainNode };
  private river!: { g: GainNode; pan: StereoPannerNode };
  private heli!: { g: GainNode; am: GainNode; whine: GainNode; pan: StereoPannerNode; lfo: OscillatorNode };
  private stove!: { g: GainNode };
  private music!: { g: GainNode; oscs: OscillatorNode[]; filter: BiquadFilterNode };
  private radioHiss: { g: GainNode } | null = null;
  private nextBird = 3;
  private nextCrackle = 0;
  private nextBreath = 0;
  volumes = { master: 0.8, ambience: 0.8, effects: 0.9, music: 0.5 };

  /** Must be called from a user gesture. */
  async start() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') await this.ctx.resume();
      return;
    }
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.master = ctx.createGain();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 3;
    this.master.connect(comp).connect(ctx.destination);
    for (const b of ['ambience', 'effects', 'music'] as Bus[]) {
      const g = ctx.createGain();
      g.connect(this.master);
      this.buses[b] = g;
    }
    this.white = this.noiseBuffer('white');
    this.pink = this.noiseBuffer('pink');
    this.brown = this.noiseBuffer('brown');
    this.buildLayers();
    this.applyVolumes();
  }

  applyVolumes() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this.volumes.master, t, 0.1);
    this.buses.ambience.gain.setTargetAtTime(this.volumes.ambience, t, 0.1);
    this.buses.effects.gain.setTargetAtTime(this.volumes.effects, t, 0.1);
    this.buses.music.gain.setTargetAtTime(this.volumes.music * 0.5, t, 0.1);
  }

  private noiseBuffer(kind: 'white' | 'pink' | 'brown'): AudioBuffer {
    const ctx = this.ctx!;
    const len = ctx.sampleRate * 4;
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1;
        if (kind === 'white') d[i] = w * 0.5;
        else if (kind === 'pink') {
          b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
          b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
          d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
          b6 = w * 0.115926;
        } else {
          last = (last + 0.02 * w) / 1.02;
          d[i] = last * 3.5;
        }
      }
    }
    return buf;
  }

  private loop(buf: AudioBuffer): AudioBufferSourceNode {
    const s = this.ctx!.createBufferSource();
    s.buffer = buf;
    s.loop = true;
    s.loopStart = Math.random();
    s.start(0, Math.random() * 3);
    return s;
  }

  private buildLayers() {
    const ctx = this.ctx!;
    const amb = this.buses.ambience;
    // Wind through trees
    {
      const src = this.loop(this.pink);
      const f = ctx.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.value = 500;
      f.Q.value = 0.6;
      const g = ctx.createGain();
      g.gain.value = 0;
      src.connect(f).connect(g).connect(amb);
      const ls = this.loop(this.white);
      const lf = ctx.createBiquadFilter();
      lf.type = 'highpass';
      lf.frequency.value = 3500;
      const leaves = ctx.createGain();
      leaves.gain.value = 0;
      ls.connect(lf).connect(leaves).connect(amb);
      // Blizzard howl: a narrow, wandering resonance that rises with the gusts.
      const ws = this.loop(this.pink);
      const wf = ctx.createBiquadFilter();
      wf.type = 'bandpass';
      wf.frequency.value = 700;
      wf.Q.value = 9;
      const whistle = ctx.createGain();
      whistle.gain.value = 0;
      ws.connect(wf).connect(whistle).connect(amb);
      this.wind = { g, f, leaves, whistle, wf };
    }
    // Rain
    {
      const src = this.loop(this.white);
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = 6000;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 500;
      const g = ctx.createGain();
      g.gain.value = 0;
      src.connect(hp).connect(f).connect(g).connect(amb);
      // roof drumming (indoors)
      const rs = this.loop(this.brown);
      const rf = ctx.createBiquadFilter();
      rf.type = 'bandpass';
      rf.frequency.value = 220;
      rf.Q.value = 0.8;
      const roof = ctx.createGain();
      roof.gain.value = 0;
      rs.connect(rf).connect(roof).connect(amb);
      this.rain = { g, f, roof };
    }
    // River (panned)
    {
      const src = this.loop(this.pink);
      const f = ctx.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.value = 900;
      f.Q.value = 0.4;
      const src2 = this.loop(this.white);
      const f2 = ctx.createBiquadFilter();
      f2.type = 'bandpass';
      f2.frequency.value = 2600;
      f2.Q.value = 1.2;
      const g2 = ctx.createGain();
      g2.gain.value = 0.25;
      const g = ctx.createGain();
      g.gain.value = 0;
      const pan = ctx.createStereoPanner();
      src.connect(f).connect(g);
      src2.connect(f2).connect(g2).connect(g);
      g.connect(pan).connect(amb);
      this.river = { g, pan };
    }
    // Stove fire bed
    {
      const src = this.loop(this.brown);
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = 400;
      const g = ctx.createGain();
      g.gain.value = 0;
      src.connect(f).connect(g).connect(amb);
      this.stove = { g };
    }
    // Helicopter: rotor-modulated noise + turbine whine
    {
      const src = this.loop(this.brown);
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = 500;
      const am = ctx.createGain();
      am.gain.value = 0.5;
      const lfo = ctx.createOscillator();
      lfo.type = 'sawtooth';
      lfo.frequency.value = 17;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 0.5;
      lfo.connect(lfoGain).connect(am.gain);
      lfo.start();
      const whineOsc = ctx.createOscillator();
      whineOsc.type = 'sawtooth';
      whineOsc.frequency.value = 1850;
      const wf = ctx.createBiquadFilter();
      wf.type = 'bandpass';
      wf.frequency.value = 1900;
      wf.Q.value = 8;
      const whine = ctx.createGain();
      whine.gain.value = 0.04;
      whineOsc.connect(wf).connect(whine);
      whineOsc.start();
      const g = ctx.createGain();
      g.gain.value = 0;
      const pan = ctx.createStereoPanner();
      src.connect(f).connect(am).connect(g);
      whine.connect(g);
      g.connect(pan).connect(this.buses.effects);
      this.heli = { g, am, whine, pan, lfo };
    }
    // Music: slow, quiet drone pad
    {
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 700;
      const g = ctx.createGain();
      g.gain.value = 0;
      const notes = [55, 82.41, 110, 164.81];
      const oscs = notes.map((n, i) => {
        const o = ctx.createOscillator();
        o.type = i % 2 ? 'triangle' : 'sine';
        o.frequency.value = n;
        o.detune.value = (i - 1.5) * 4;
        const og = ctx.createGain();
        og.gain.value = 0.18 / (i + 1);
        o.connect(og).connect(filter);
        o.start();
        return o;
      });
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 0.05;
      const lg = ctx.createGain();
      lg.gain.value = 250;
      lfo.connect(lg).connect(filter.frequency);
      lfo.start();
      filter.connect(g).connect(this.buses.music);
      this.music = { g, oscs, filter };
    }
  }

  /** Per-frame ambience update. */
  update(dt: number, s: { wind: number; snow: number; stove: number; sheltered: boolean; riverDistance: number; riverPan: number; stoveDistance: number; day: number; stamina: number; inGame: boolean; musicLevel: number }) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const indoor = s.sheltered ? 0.3 : 1;
    const gust = 0.65 + 0.35 * Math.sin(t * 0.43) * Math.sin(t * 0.17 + 1.3);
    this.wind.g.gain.setTargetAtTime((0.07 + s.wind * 0.3 * gust) * indoor, t, 0.5);
    this.wind.f.frequency.setTargetAtTime((s.sheltered ? 240 : 360) + s.wind * 420 * gust, t, 0.5);
    this.wind.leaves.gain.setTargetAtTime(s.wind * 0.035 * indoor * (0.6 + 0.4 * Math.sin(t * 0.7)), t, 0.3);
    const howl = Math.max(0, s.wind - 0.7) * gust;
    this.wind.whistle.gain.setTargetAtTime(howl * 0.22 * (s.sheltered ? 0.5 : 1), t, 0.6);
    this.wind.wf.frequency.setTargetAtTime(520 + 380 * gust + Math.sin(t * 0.9) * 90, t, 0.4);
    // Blowing snow: a fine hiss outdoors; indoors the wind presses on the walls as a low rumble.
    this.rain.g.gain.setTargetAtTime(s.snow * s.wind * 0.12 * (s.sheltered ? 0 : 1), t, 0.6);
    this.rain.f.frequency.setTargetAtTime(9000, t, 0.3);
    this.rain.roof.gain.setTargetAtTime(s.sheltered ? s.wind * 0.18 * gust : 0, t, 0.4);
    const rv = 0.5 / (1 + Math.max(0, s.riverDistance - 4) / 9);
    this.river.g.gain.setTargetAtTime(rv * (s.sheltered ? 0.4 : 1), t, 0.3);
    this.river.pan.pan.setTargetAtTime(Math.max(-0.9, Math.min(0.9, s.riverPan)), t, 0.2);
    this.stove.g.gain.setTargetAtTime((0.25 * s.stove) / (1 + s.stoveDistance * s.stoveDistance * 0.3), t, 0.3);
    this.music.g.gain.setTargetAtTime(s.musicLevel, t, 2);

    // Birds in calm daylight
    this.nextBird -= dt;
    if (this.nextBird <= 0) {
      this.nextBird = 2 + Math.random() * 7;
      if (s.snow < 0.1 && s.wind < 0.5 && s.day > 0.5 && Math.random() < 0.3) this.bird();
    }
    if (s.stove > 0 && s.stoveDistance < 6) {
      this.nextCrackle -= dt;
      if (this.nextCrackle <= 0) {
        this.nextCrackle = 0.05 + Math.random() * 0.4;
        this.crackle(0.3 / (1 + s.stoveDistance));
      }
    }
    if (s.inGame && s.stamina < 30) {
      this.nextBreath -= dt;
      if (this.nextBreath <= 0) {
        this.nextBreath = 0.9 + s.stamina / 40;
        this.breath(0.12 * (1 - s.stamina / 30));
      }
    }
  }

  private env(g: GainNode, t: number, a: number, peak: number, d: number) {
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
  }

  private burst(buf: AudioBuffer, type: BiquadFilterType, freq: number, q: number, peak: number, a: number, d: number, bus: Bus = 'effects', pan = 0, delay = 0) {
    const ctx = this.ctx!;
    const t = ctx.currentTime + delay;
    const s = ctx.createBufferSource();
    s.buffer = buf;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    s.connect(f).connect(g).connect(p).connect(this.buses[bus]);
    this.env(g, t, a, peak, d);
    s.start(t, Math.random() * 3);
    s.stop(t + a + d + 0.05);
  }

  footstep(surface: Surface, intensity: number) {
    if (!this.ctx) return;
    const k = intensity;
    switch (surface) {
      case 'mud':
        this.burst(this.brown, 'lowpass', 600, 1, 0.5 * k, 0.01, 0.18);
        this.burst(this.white, 'bandpass', 1400, 3, 0.06 * k, 0.03, 0.12, 'effects', 0, 0.04);
        break;
      case 'gravel':
      case 'rock':
        for (let i = 0; i < 4; i++) this.burst(this.white, 'highpass', 2500 + Math.random() * 2500, 1, 0.12 * k, 0.002, 0.03 + Math.random() * 0.04, 'effects', 0, i * 0.018);
        this.burst(this.brown, 'lowpass', 300, 1, 0.2 * k, 0.005, 0.08);
        break;
      case 'wood': {
        this.burst(this.brown, 'lowpass', 260, 4, 0.7 * k, 0.003, 0.14);
        this.burst(this.white, 'bandpass', 1800, 2, 0.05 * k, 0.002, 0.04);
        break;
      }
      case 'water':
        this.burst(this.white, 'bandpass', 900, 0.8, 0.28 * k, 0.02, 0.35);
        this.burst(this.white, 'highpass', 3000, 1, 0.08 * k, 0.04, 0.25);
        break;
      default:
        // Snow: a compressed crunch with a dry squeak on top (everything outdoors is under snow).
        this.burst(this.brown, 'lowpass', 260, 1, 0.3 * k, 0.01, 0.12);
        for (let i = 0; i < 3; i++) this.burst(this.white, 'bandpass', 1300 + Math.random() * 1600, 2.5, 0.09 * k, 0.006, 0.05 + Math.random() * 0.04, 'effects', 0, 0.015 + i * 0.03);
    }
  }

  thunder(distance: number) {
    if (!this.ctx) return;
    const delay = Math.min(9, distance / 343);
    const k = Math.max(0.15, 1.2 - distance / 2600);
    this.burst(this.brown, 'lowpass', 140 + 300 * k, 0.7, 1.1 * k, 0.05 + (1 - k) * 0.5, 3.5 + (1 - k) * 3, 'ambience', Math.random() - 0.5, delay);
    this.burst(this.white, 'lowpass', 900 * k, 0.7, 0.25 * k * k, 0.01, 0.6, 'ambience', 0, delay);
  }

  bird() {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const pan = Math.random() * 1.6 - 0.8;
    const base = 2200 + Math.random() * 2400;
    const notes = 2 + Math.floor(Math.random() * 4);
    for (let i = 0; i < notes; i++) {
      const o = ctx.createOscillator();
      o.type = 'sine';
      const g = ctx.createGain();
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      const st = t + i * (0.12 + Math.random() * 0.08);
      o.frequency.setValueAtTime(base * (1 + Math.random() * 0.2), st);
      o.frequency.exponentialRampToValueAtTime(base * (0.7 + Math.random() * 0.6), st + 0.09);
      o.connect(g).connect(p).connect(this.buses.ambience);
      this.env(g, st, 0.01, 0.025, 0.1);
      o.start(st);
      o.stop(st + 0.15);
    }
  }

  crackle(v: number) {
    this.burst(this.white, 'highpass', 2000 + Math.random() * 3000, 1, v * Math.random(), 0.001, 0.02, 'ambience');
  }

  /** Axe bite into dry wood: a short knock with a woody body. */
  chop() {
    if (!this.ctx) return;
    this.burst(this.brown, 'bandpass', 380 + Math.random() * 80, 2.5, 0.7, 0.002, 0.09);
    this.burst(this.white, 'bandpass', 1700 + Math.random() * 400, 3, 0.25, 0.001, 0.04);
  }

  /** The hinge giving way as a tree starts to go: a groaning creak and splintering cracks. */
  treeCrack() {
    if (!this.ctx) return;
    for (let i = 0; i < 7; i++) this.burst(this.white, 'bandpass', 1800 + Math.random() * 2200, 4, 0.22 + Math.random() * 0.2, 0.001, 0.03 + Math.random() * 0.05, 'effects', 0, i * (0.08 + Math.random() * 0.12));
    for (let i = 0; i < 3; i++) this.burst(this.brown, 'bandpass', 160 + Math.random() * 60, 9, 0.5, 0.08, 0.35, 'effects', 0, 0.1 + i * 0.3);
  }

  /** Branches tearing through the air as a tree comes down. */
  treeSwish(level: number) {
    if (!this.ctx) return;
    this.burst(this.pink, 'highpass', 900, 0.7, 0.18 * level, 0.6, 0.6);
  }

  /** A trunk hitting deep snow: a heavy thump, the powder, a last crack of branches. */
  treeThud(size: number) {
    if (!this.ctx) return;
    const k = Math.min(1, Math.max(0.35, size));
    this.burst(this.brown, 'lowpass', 120 + 80 * k, 1.2, 1.1 * k, 0.005, 0.5 + 0.4 * k);
    this.burst(this.white, 'lowpass', 1400, 0.6, 0.3 * k, 0.02, 0.9);
    for (let i = 0; i < 4; i++) this.burst(this.white, 'bandpass', 1500 + Math.random() * 1500, 3, 0.12 * k, 0.001, 0.05, 'effects', 0, 0.05 + Math.random() * 0.3);
  }

  /** A rifle shot: a sharp crack, the low boom, and echoes off the valley sides. */
  gunshot() {
    if (!this.ctx) return;
    this.burst(this.white, 'highpass', 1800, 0.7, 1.0, 0.0005, 0.06);
    this.burst(this.white, 'lowpass', 2600, 0.6, 0.9, 0.001, 0.25);
    this.burst(this.brown, 'lowpass', 160, 0.8, 1.0, 0.002, 0.7);
    for (let i = 0; i < 4; i++) this.burst(this.brown, 'lowpass', 420 - i * 60, 0.7, 0.32 / (i + 1), 0.04, 0.9, 'effects', i % 2 ? 0.5 : -0.5, 0.35 + i * 0.55 + Math.random() * 0.2);
  }

  /** Working the bolt: lift, back, forward, down. */
  bolt() {
    if (!this.ctx) return;
    for (const [d, f] of [[0, 2600], [0.09, 1900], [0.24, 2100], [0.33, 3000]] as const) this.burst(this.white, 'bandpass', f, 4, 0.22, 0.001, 0.035, 'effects', 0, d);
  }

  /** Pressing a round into the magazine. */
  loadRound() {
    if (!this.ctx) return;
    this.burst(this.white, 'bandpass', 3200, 5, 0.16, 0.001, 0.03);
    this.burst(this.brown, 'bandpass', 700, 3, 0.12, 0.002, 0.05, 'effects', 0, 0.02);
  }

  /** A trigger pull on an empty chamber. */
  dryFire() {
    if (!this.ctx) return;
    this.burst(this.white, 'bandpass', 3800, 6, 0.18, 0.001, 0.02);
  }

  /** A deep bear huff or roar, panned toward where it is (-1 left .. 1 right). */
  bear(roar: boolean, pan: number, level = 1) {
    if (!this.ctx) return;
    if (roar) {
      this.burst(this.brown, 'bandpass', 140, 1.4, 0.9 * level, 0.08, 1.1, 'effects', pan);
      this.burst(this.pink, 'bandpass', 420, 1.6, 0.35 * level, 0.1, 0.9, 'effects', pan);
    } else {
      for (let i = 0; i < 2; i++) this.burst(this.pink, 'bandpass', 260, 1.2, 0.45 * level, 0.02, 0.22, 'effects', pan, i * 0.34);
    }
  }

  breath(v: number) {
    if (!this.ctx) return;
    this.burst(this.pink, 'bandpass', 900, 1.2, v, 0.25, 0.4);
  }

  click() {
    if (!this.ctx) return;
    this.burst(this.white, 'highpass', 4000, 1, 0.12, 0.001, 0.025);
  }

  pickup() {
    if (!this.ctx) return;
    this.burst(this.brown, 'lowpass', 400, 1, 0.3, 0.005, 0.08);
    this.burst(this.white, 'bandpass', 2400, 2, 0.08, 0.002, 0.06, 'effects', 0, 0.05);
  }

  splash(big: boolean) {
    if (!this.ctx) return;
    this.burst(this.white, 'lowpass', 1800, 0.7, big ? 0.9 : 0.4, 0.01, big ? 1.4 : 0.5);
    this.burst(this.brown, 'lowpass', 200, 1, big ? 0.8 : 0.3, 0.01, 0.6);
  }

  crash() {
    if (!this.ctx) return;
    for (let i = 0; i < 6; i++) this.burst(this.brown, 'lowpass', 300 + Math.random() * 300, 3, 0.6, 0.004, 0.2 + Math.random() * 0.2, 'effects', 0, i * 0.07);
    this.burst(this.white, 'bandpass', 1200, 1, 0.3, 0.01, 0.5);
  }

  /** Radio chatter: bandpassed noise shaped into syllables, with static. */
  radio(durationSec: number) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime;
    this.burst(this.white, 'bandpass', 2500, 0.8, 0.25, 0.005, 0.15);
    const src = ctx.createBufferSource();
    src.buffer = this.pink;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = 1100;
    f.Q.value = 2.5;
    const g = ctx.createGain();
    g.gain.value = 0;
    src.connect(f).connect(g).connect(this.buses.effects);
    let t = t0 + 0.15;
    while (t < t0 + durationSec) {
      const syl = 0.08 + Math.random() * 0.14;
      g.gain.setTargetAtTime(0.35 + Math.random() * 0.25, t, 0.015);
      f.frequency.setTargetAtTime(800 + Math.random() * 900, t, 0.03);
      g.gain.setTargetAtTime(0.02, t + syl, 0.02);
      t += syl + (Math.random() < 0.15 ? 0.25 : 0.04);
    }
    g.gain.setTargetAtTime(0, t0 + durationSec, 0.05);
    src.start(t0, Math.random() * 3);
    src.stop(t0 + durationSec + 0.3);
    // static hiss underneath
    const hs = ctx.createBufferSource();
    hs.buffer = this.white;
    const hf = ctx.createBiquadFilter();
    hf.type = 'bandpass';
    hf.frequency.value = 3000;
    const hg = ctx.createGain();
    hg.gain.value = 0.04;
    hs.connect(hf).connect(hg).connect(this.buses.effects);
    hs.start(t0);
    hs.stop(t0 + durationSec + 0.2);
    this.burst(this.white, 'bandpass', 2500, 0.8, 0.2, 0.005, 0.12, 'effects', 0, durationSec + 0.1);
  }

  /** Continuous static (e.g. dead radio, tuning). */
  setStatic(level: number) {
    if (!this.ctx) return;
    if (!this.radioHiss) {
      const s = this.loop(this.white);
      const f = this.ctx.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.value = 2800;
      f.Q.value = 0.7;
      const g = this.ctx.createGain();
      g.gain.value = 0;
      s.connect(f).connect(g).connect(this.buses.effects);
      this.radioHiss = { g };
    }
    this.radioHiss.g.gain.setTargetAtTime(level * 0.12, this.ctx.currentTime, 0.05);
  }

  private engines = new Map<string, { g: GainNode; osc: OscillatorNode; f: BiquadFilterNode }>();
  /** A small engine (snowmachine or generator): loudness 0..1 and firing rate in Hz. */
  setEngine(id: 'sled' | 'generator', level: number, hz: number) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    let e = this.engines.get(id);
    if (!e) {
      if (level <= 0) return;
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = hz;
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = 420;
      f.Q.value = 2;
      const noise = this.loop(this.brown);
      const ng = ctx.createGain();
      ng.gain.value = 0.35;
      const g = ctx.createGain();
      g.gain.value = 0;
      osc.connect(f);
      noise.connect(ng).connect(f);
      f.connect(g).connect(this.buses.effects);
      osc.start();
      e = { g, osc, f };
      this.engines.set(id, e);
    }
    const t = ctx.currentTime;
    e.g.gain.setTargetAtTime(Math.max(0, Math.min(1, level)) * 0.22, t, 0.15);
    e.osc.frequency.setTargetAtTime(hz, t, 0.2);
    e.f.frequency.setTargetAtTime(300 + hz * 6, t, 0.2);
  }

  /** Helicopter loudness (0..1) and stereo pan. */
  setHelicopter(level: number, pan: number, rotor = 1) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.heli.g.gain.setTargetAtTime(level * 0.9, t, 0.2);
    this.heli.pan.pan.setTargetAtTime(Math.max(-1, Math.min(1, pan)), t, 0.1);
    this.heli.lfo.frequency.setTargetAtTime(6 + 11 * rotor, t, 0.3);
  }

  setMusicMood(mood: 'calm' | 'tense' | 'resolve') {
    if (!this.ctx) return;
    const sets = { calm: [55, 82.41, 110, 164.81], tense: [49, 73.42, 103.83, 146.83], resolve: [65.41, 98, 130.81, 196] };
    const t = this.ctx.currentTime;
    this.music.oscs.forEach((o, i) => o.frequency.setTargetAtTime(sets[mood][i], t, 3));
  }
}
