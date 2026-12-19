/**
 * Bushcraft: fire in the open and snares for snowshoe hares.
 *
 *  - Trees: snap dead twigs for kindling by hand. With the hatchet, fell a
 *    standing dead spruce (a snag) for firewood, or cut green poles from a
 *    young live spruce to make a fire base on snow.
 *    Felling is shown: you swing the hatchet at the trunk until the hinge
 *    cracks, then the tree tips away from you (a rigid pole falling about its
 *    stump: angular acceleration 3g·sinθ / 2L), throws up the snow where it
 *    lands, and only then does time skip for limbing and bucking.
 *  - Campfire: tinder (the match tin), kindling and firewood, laid on a base
 *    of green poles. A fire built straight on the snow melts down into it and
 *    dies (FM 21-76, ch. 7). It warms and dries you within a few meters, less
 *    in wind, and burns about 1.5 game hours per armload.
 *  - Snares: hares travel on runs packed into the snow (ADF&G). A snare set
 *    on a run catches a hare a few game hours later, most of the time. The
 *    meat must be cooked before eating.
 *
 * All the timings and amounts are gameplay values, not field guidance.
 */
import * as THREE from 'three';
import type { Game } from '../core/Game';
import type { Mission } from './Mission';
import type { TreeInstance } from '../world/Forest';
import { addSnow } from '../rendering/Shared';
import { LANDMARKS, riverSignedDistance, trailDistance } from '../world/Layout';
import { GAME_MINUTES_PER_SECOND } from '../environment/Environment';
import { Random } from '../core/Random';
import { settle } from '../world/Settle';

/** Game hours one armload of firewood keeps a campfire going. */
export const FIRE_LOAD_HOURS = 1.5;
/** A fire without a base sinks into the snow: fuel burns this many times faster. */
const NO_BASE_BURN = 5;
/** A young spruce small enough to cut green poles from (tree height, m). */
const POLE_TREE_MAX_H = 7.5;

interface Campfire {
  id: string;
  pos: THREE.Vector3;
  base: boolean;
  /** Game hours of fuel left. */
  fuel: number;
  lit: boolean;
  group: THREE.Group;
  flames: THREE.Mesh[];
  embers: THREE.Mesh;
  light: THREE.PointLight;
  smoke: THREE.Sprite[];
  /** Real seconds since lighting (for the flame build-up). */
  age: number;
  /** Set when a fire on bare snow has gone out (the consequence is linked once). */
  sankRecorded: boolean;
  decisionId?: string;
}

interface Felling {
  t: TreeInstance;
  stage: 'chop' | 'lean' | 'fall' | 'down';
  /** Seconds in the current stage. */
  time: number;
  /** Seconds spent chopping (drives the swing phase). */
  chopT: number;
  swings: number;
  hits: number;
  /** The stand-in tree: `pivot` sits at the cut and turns about `axis`; `obj` hangs from it. */
  pivot: THREE.Group;
  obj: THREE.Group;
  dir: THREE.Vector3;
  axis: THREE.Vector3;
  theta: number;
  omega: number;
  /** Wobble after a hit (radians, decaying). */
  shake: number;
  swished: boolean;
  bounces: number;
  /** Where the player stands to chop. */
  stand: THREE.Vector3;
  then: () => void;
}

/** Seconds per hatchet swing; the blade lands at SWING_HIT of the way through. */
const SWING = 0.9;
const SWING_HIT = 0.6;
/** Height of the felling cut above the snow (m). */
const CUT_H = 0.35;

/** A small pool of soft round particles (powder snow, wood chips). */
class Particles {
  readonly points: THREE.Points;
  private pos: Float32Array;
  private col: Float32Array;
  private vel: Float32Array;
  private life: Float32Array;
  private maxLife: Float32Array;
  private base: Float32Array;
  private next = 0;
  constructor(private n: number, size: number, tex: THREE.Texture, private gravity: number, private drag: number, private opacity = 1) {
    const geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(n * 3).fill(-1e4);
    this.col = new Float32Array(n * 4);
    this.vel = new Float32Array(n * 3);
    this.life = new Float32Array(n);
    this.maxLife = new Float32Array(n).fill(1);
    this.base = new Float32Array(n * 3);
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.PointsMaterial({ size, map: tex, vertexColors: true, transparent: true, depthWrite: false, sizeAttenuation: true });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
  }
  emit(p: THREE.Vector3, v: THREE.Vector3, life: number, color: THREE.Color) {
    const i = this.next;
    this.next = (this.next + 1) % this.n;
    this.pos.set([p.x, p.y, p.z], i * 3);
    this.vel.set([v.x, v.y, v.z], i * 3);
    this.base.set([color.r, color.g, color.b], i * 3);
    this.life[i] = this.maxLife[i] = life;
  }
  update(dt: number, light: number) {
    const k = Math.exp(-this.drag * dt);
    for (let i = 0; i < this.n; i++) {
      if (this.life[i] <= 0) {
        this.col[i * 4 + 3] = 0;
        continue;
      }
      this.life[i] -= dt;
      const j = i * 3;
      this.vel[j] *= k;
      this.vel[j + 2] *= k;
      this.vel[j + 1] = this.vel[j + 1] * k - this.gravity * dt;
      this.pos[j] += this.vel[j] * dt;
      this.pos[j + 1] += this.vel[j + 1] * dt;
      this.pos[j + 2] += this.vel[j + 2] * dt;
      const f = Math.max(0, this.life[i] / this.maxLife[i]);
      this.col[i * 4] = this.base[j] * light;
      this.col[i * 4 + 1] = this.base[j + 1] * light;
      this.col[i * 4 + 2] = this.base[j + 2] * light;
      // Swells in, then thins out as it settles.
      this.col[i * 4 + 3] = this.opacity * Math.min(1, (1 - f) * 8) * Math.min(1, f * 1.6);
    }
    this.points.geometry.attributes.position.needsUpdate = true;
    this.points.geometry.attributes.color.needsUpdate = true;
  }
  dispose() {
    this.points.removeFromParent();
    this.points.geometry.dispose();
    (this.points.material as THREE.Material).dispose();
  }
}

interface HareRun {
  pts: THREE.Vector3[];
}

interface Snare {
  id: string;
  pos: THREE.Vector3;
  /** Game minute (env.time) the hare is caught, or Infinity if this snare stays empty. */
  catchAt: number;
  group: THREE.Group;
  hare: THREE.Object3D;
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export class Bushcraft {
  readonly fires: Campfire[] = [];
  readonly runs: HareRun[] = [];
  readonly snares: Snare[] = [];
  private group = new THREE.Group();
  private grid = new Map<number, TreeInstance[]>();
  private twigged = new Set<TreeInstance>();
  private target: TreeInstance | null = null;
  private targetRun: THREE.Vector3 | null = null;
  private treeIt!: { position: THREE.Vector3; radius: number };
  private runIt!: { position: THREE.Vector3 };
  private stump: THREE.Object3D | null = null;
  private flameMat: THREE.ShaderMaterial;
  private smokeMat: THREE.SpriteMaterial;
  private rng: Random;
  private fireCount = 0;
  private snareCount = 0;
  flags = { paceRecorded: false, baseRecorded: false, snareRecorded: false, firstFireTold: false, runSeen: false };
  /** A tree being felled right now (the swings, the fall, the landing). */
  felling: Felling | null = null;
  private snowFx: Particles | null = null;
  private chipFx: Particles | null = null;

  constructor(private g: Game, private m: Mission) {
    this.rng = new Random(g.world.seed * 7 + 404);
    this.flameMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uPower: { value: 1 } },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform float uTime; uniform float uPower;
        varying vec2 vUv;
        float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
        void main() {
          vec2 uv = vUv;
          float t = uTime;
          float turb = n(vec2(uv.x * 5.0, uv.y * 3.5 - t * 2.6)) * 0.6 + n(vec2(uv.x * 11.0, uv.y * 7.0 - t * 4.1)) * 0.4;
          float x = (uv.x - 0.5) * 2.0 + (turb - 0.5) * 0.55 * uv.y;
          float width = mix(0.95, 0.05, pow(uv.y, 0.8)) * uPower;
          float body = 1.0 - smoothstep(width * 0.55, width, abs(x));
          body *= smoothstep(0.0, 0.08, uv.y) * (1.0 - smoothstep(0.45 * uPower + 0.25, 1.0, uv.y + (turb - 0.5) * 0.35));
          float core = body * (1.0 - smoothstep(0.0, 0.5, uv.y)) * (1.0 - smoothstep(0.0, width * 0.6, abs(x)));
          vec3 col = mix(vec3(1.0, 0.32, 0.05), vec3(1.0, 0.72, 0.28), core);
          col = mix(col, vec3(1.0, 0.93, 0.75), core * core);
          float a = body * (0.55 + 0.45 * turb);
          if (a < 0.01) discard;
          gl_FragColor = vec4(col * a * 1.6, a);
        }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const cx = c.getContext('2d')!;
    const grd = cx.createRadialGradient(32, 32, 2, 32, 32, 31);
    grd.addColorStop(0, 'rgba(255,255,255,0.55)');
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    cx.fillStyle = grd;
    cx.fillRect(0, 0, 64, 64);
    this.smokeMat = new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), color: 0x8f949a, transparent: true, depthWrite: false, opacity: 0.25 });
  }

  /* ------------------------------------------------------------------ Setup */
  async setup() {
    const g = this.g;
    this.group.name = 'bushcraft';
    g.scene.add(this.group);
    for (const t of g.world.forest.trees) {
      if (t.height < 2.5) continue;
      const k = this.key(Math.floor(t.x / 4), Math.floor(t.z / 4));
      const l = this.grid.get(k);
      if (l) l.push(t);
      else this.grid.set(k, [t]);
    }
    const stump = await g.assets.gltf('tree_stump_01');
    if (stump) {
      const s = stump.scene.clone(true);
      s.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.material = addSnow((o.material as THREE.MeshStandardMaterial).clone(), { amount: 0.8, from: 0.4, to: 0.8 });
          o.castShadow = true;
          o.receiveShadow = true;
        }
      });
      const box = new THREE.Box3().setFromObject(s);
      const size = box.getSize(new THREE.Vector3());
      s.position.y -= box.min.y;
      const wrap = new THREE.Group();
      wrap.add(s);
      wrap.userData.width = Math.max(size.x, size.z);
      this.stump = wrap;
    }
    this.buildRuns();
    this.register();
  }

  private key(i: number, j: number) {
    return (i + 4096) * 8192 + (j + 4096);
  }

  /* -------------------------------------------------------------- Hare runs */
  private buildRuns() {
    const g = this.g;
    const hf = g.world.hf;
    const rng = this.rng;
    const centers: [number, number][] = [];
    let guard = 0;
    while (centers.length < 9 && guard++ < 600) {
      const x = rng.range(-175, 175);
      const z = rng.range(-175, 175);
      if (trailDistance(x, z).d < 7) continue;
      if (Math.abs(riverSignedDistance(x, z)) < 9) continue;
      if (LANDMARKS.some((l) => Math.hypot(x - l.x, z - l.z) < Math.max(l.clearRadius, 10) + 6)) continue;
      // Hares keep to cover: need several trees close by.
      if (this.treesNear(x, z, 7).length < 4) continue;
      // Spread them out, but keep a few within reach of the cabin and the shed.
      if (centers.some(([cx, cz]) => Math.hypot(x - cx, z - cz) < 45)) continue;
      centers.push([x, z]);
    }
    // Guarantee two runs a short walk from the cabin, so the mechanic is findable.
    const cabin = LANDMARKS.find((l) => l.id === 'cabin')!;
    for (const [dx, dz] of [[30, -22], [-26, 30]] as const) {
      let x = cabin.x + dx;
      let z = cabin.z + dz;
      for (let i = 0; i < 20 && (trailDistance(x, z).d < 6 || this.treesNear(x, z, 6).length < 2); i++) {
        x += rng.range(-6, 6);
        z += rng.range(-6, 6);
      }
      centers.unshift([x, z]);
    }
    const prints: THREE.Matrix4[] = [];
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    for (const [cx, cz] of centers) {
      let a = rng.range(0, Math.PI * 2);
      const pts: THREE.Vector3[] = [];
      let x = cx - Math.cos(a) * 14;
      let z = cz - Math.sin(a) * 14;
      for (let i = 0; i < 30; i++) {
        pts.push(new THREE.Vector3(x, hf.height(x, z), z));
        a += rng.range(-0.35, 0.35);
        x += Math.cos(a) * 1.0;
        z += Math.sin(a) * 1.0;
        if (Math.abs(x) > 190 || Math.abs(z) > 190) break;
      }
      this.runs.push({ pts });
      // One bound every ~1 m: two long hind prints ahead of two small fore prints.
      for (let i = 1; i < pts.length; i++) {
        const p = pts[i];
        const d = new THREE.Vector3().subVectors(p, pts[i - 1]).setY(0).normalize();
        const yaw = Math.atan2(d.x, d.z);
        e.set(-Math.PI / 2, 0, -yaw + rng.range(-0.15, 0.15), 'YXZ');
        q.setFromEuler(e);
        // Pressed into the slope, not flat over it.
        q.premultiply(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), hf.normal(p.x, p.z)));
        const mat = new THREE.Matrix4().compose(new THREE.Vector3(p.x, p.y + 0.03, p.z), q, new THREE.Vector3(1, 1, 1));
        prints.push(mat);
      }
    }
    // The packed runway: a soft, shaded trough along each run.
    {
      const c = document.createElement('canvas');
      c.width = 64;
      c.height = 4;
      const cx = c.getContext('2d')!;
      const grd = cx.createLinearGradient(0, 0, 64, 0);
      grd.addColorStop(0, 'rgba(255,255,255,0)');
      grd.addColorStop(0.35, 'rgba(255,255,255,1)');
      grd.addColorStop(0.65, 'rgba(255,255,255,1)');
      grd.addColorStop(1, 'rgba(255,255,255,0)');
      cx.fillStyle = grd;
      cx.fillRect(0, 0, 64, 4);
      const tm = new THREE.MeshStandardMaterial({
        color: 0x93a1b4, alphaMap: new THREE.CanvasTexture(c), transparent: true, side: THREE.DoubleSide, opacity: 0.38, depthWrite: false, roughness: 1,
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
      });
      for (const run of this.runs) {
        const pos: number[] = [];
        const uv: number[] = [];
        const idx: number[] = [];
        const pts = run.pts;
        for (let i = 0; i < pts.length; i++) {
          const a = pts[Math.max(0, i - 1)];
          const b = pts[Math.min(pts.length - 1, i + 1)];
          const dx = b.x - a.x;
          const dz = b.z - a.z;
          const l = Math.hypot(dx, dz) || 1;
          const nx = -dz / l;
          const nz = dx / l;
          const w = 0.22 * Math.min(1, i / 3, (pts.length - 1 - i) / 3 + 0.01);
          for (const sgn of [-1, 1]) {
            const x = pts[i].x + nx * w * sgn;
            const z = pts[i].z + nz * w * sgn;
            pos.push(x, hf.height(x, z) + 0.025, z);
            uv.push(sgn < 0 ? 0 : 1, i);
          }
          if (i > 0) {
            const k = i * 2;
            idx.push(k - 2, k - 1, k, k - 1, k + 1, k);
          }
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
        geo.setIndex(idx);
        geo.setAttribute('normal', new THREE.Float32BufferAttribute(new Array(pos.length).fill(0).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
        const trough = new THREE.Mesh(geo, tm);
        trough.receiveShadow = true;
        trough.renderOrder = 1;
        this.group.add(trough);
      }
    }
    // Print texture: a bound of a snowshoe hare (alpha-only, shaded blue-grey).
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 128;
    const x2 = c.getContext('2d')!;
    x2.fillStyle = '#fff';
    const blob = (x: number, y: number, rx: number, ry: number, rot = 0) => {
      x2.beginPath();
      x2.ellipse(x, y, rx, ry, rot, 0, Math.PI * 2);
      x2.fill();
    };
    x2.filter = 'blur(2px)';
    blob(20, 26, 9, 20, -0.12); // hind feet: big, side by side, ahead
    blob(44, 26, 9, 20, 0.12);
    blob(30, 76, 5, 7); // fore feet: small, one behind the other
    blob(33, 98, 5, 7);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.MeshStandardMaterial({
      color: 0x8b97a8, alphaMap: tex, transparent: true, depthWrite: false, roughness: 1,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, opacity: 0.75,
    });
    const im = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.26, 0.5), mat, prints.length);
    prints.forEach((mm, i) => im.setMatrixAt(i, mm));
    im.receiveShadow = true;
    im.frustumCulled = false;
    im.renderOrder = 1;
    this.group.add(im);
  }

  treesNear(x: number, z: number, r: number): TreeInstance[] {
    const out: TreeInstance[] = [];
    const i0 = Math.floor((x - r) / 4);
    const i1 = Math.floor((x + r) / 4);
    const j0 = Math.floor((z - r) / 4);
    const j1 = Math.floor((z + r) / 4);
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++)
        for (const t of this.grid.get(this.key(i, j)) ?? []) if (!t.felled && Math.hypot(t.x - x, t.z - z) < r) out.push(t);
    return out;
  }

  /* --------------------------------------------------------- Interactables */
  private register() {
    const g = this.g;
    const I = g.interactions;
    this.treeIt = I.add({
      id: 'tree-work', position: new THREE.Vector3(0, -1e4, 0), radius: 0.45, reach: 2.4,
      enabled: () => this.target !== null && this.treePrompt(this.target) !== null,
      prompt: () => (this.target ? this.treePrompt(this.target) : null),
      action: () => this.target && this.workTree(this.target),
    });
    this.runIt = I.add({
      id: 'hare-run', position: new THREE.Vector3(0, -1e4, 0), radius: 0.7, reach: 2.6,
      enabled: () => this.targetRun !== null,
      prompt: () => (g.inventory.has('snare') ? 'Set a snare on this hare run' : 'Hare run: tracks packed into the snow'),
      action: () => this.onRun(),
    });
  }

  private treePrompt(t: TreeInstance): string | null {
    const axe = this.g.inventory.has('axe');
    const twigs = !this.twigged.has(t);
    if (t.species === 'snag') {
      if (axe) return 'Fell the dead spruce for firewood (about 30 min)';
      return twigs ? 'Snap dead twigs off the snag for kindling' : null;
    }
    if (axe && t.species !== 'birch' && t.height < POLE_TREE_MAX_H) return 'Cut green poles from this young spruce (about 10 min)';
    if (twigs && t.species !== 'birch') return 'Snap dead lower twigs for kindling';
    return null;
  }

  private workTree(t: TreeInstance) {
    const g = this.g;
    const axe = g.inventory.has('axe');
    if (t.species === 'snag' && axe) return this.paceDialog(t);
    if (axe && t.species !== 'birch' && t.height < POLE_TREE_MAX_H) {
      this.startFelling(t, 3, () =>
        this.timed(10, () => {
          this.clearFelled();
          this.m.give('greenpoles', 1, 'cut');
          g.survival.energy = Math.max(0, g.survival.energy - 2);
          g.hud.notify('Limbed it and cut green poles: enough for one fire base');
        }),
      );
      return;
    }
    this.twigged.add(t);
    this.m.give('kindling', 1, 'gathered');
    g.audio.crackle(0.6);
    g.audio.pickup();
    g.hud.notify(`Kindling added (${g.inventory.count('kindling')})`);
  }

  /** Chopping is hard work: the player chooses how to dress and pace it. */
  private paceDialog(t: TreeInstance) {
    const g = this.g;
    g.pauseForModal();
    const go = (paced: boolean) => {
      g.resumeFromModal();
      this.startFelling(t, paced ? 6 : 5, () => this.timed(paced ? 40 : 25, () => {
        this.clearFelled();
        const s = g.survival;
        if (paced) {
          s.wetness = Math.min(100, s.wetness + 2);
          s.warmth = Math.min(100, s.warmth + 6);
          s.energy = Math.max(0, s.energy - 5);
        } else {
          // Working hot in a closed parka: sweat soaks the inner layers.
          s.wetness = Math.min(100, s.wetness + 22);
          s.warmth = Math.min(100, s.warmth + 10);
          s.energy = Math.max(0, s.energy - 7);
          s.stamina = Math.max(0, s.stamina - 50);
        }
        this.m.give('firewood', 2, 'felled');
        this.m.give('kindling', 1, 'felled');
        g.hud.notify(`Bucked the snag into rounds: firewood ×2, kindling ×1${paced ? '' : ' · your base layers are damp with sweat'}`);
        if (!this.flags.paceRecorded) {
          this.flags.paceRecorded = true;
          const rec = g.decisions.record('work-pace', paced ? 'paced' : 'sweated');
          if (!paced) g.decisions.link(rec.id, 'Sweat soaked the inner layers: wetness rose by 22 (simulated).', 'immediate');
        }
      }));
    };
    g.modals.dialog('Felling a dead spruce', [
      'Chopping is hard work, and you will heat up fast. Sweat soaks into your layers, and damp layers stop insulating once you stop moving.',
    ], [['Firewood', 'about 2 armloads'], ['Wetness now', `${Math.round(g.survival.wetness)}%`]], [
      { label: 'Open the parka and pace yourself (about 40 min)', primary: true, action: () => go(true) },
      { label: 'Keep everything zipped and work fast (about 25 min)', action: () => go(false) },
      { label: 'Not now', action: () => g.resumeFromModal() },
    ]);
  }

  /* ---------------------------------------------------------------- Felling */
  /** Swing phase 0..1 of the hatchet while chopping (for the hands), or null. */
  get chopPhase(): number | null {
    const f = this.felling;
    return f && f.stage === 'chop' ? (f.chopT % SWING) / SWING : null;
  }

  /** Chop the tree down in front of the player, then call `then` once it has landed. */
  private startFelling(t: TreeInstance, swings: number, then: () => void) {
    const g = this.g;
    const p = g.player.position;
    const away = new THREE.Vector3(t.x - p.x, 0, t.z - p.z);
    if (away.lengthSq() < 1e-4) away.set(0, 0, -1);
    away.normalize();
    // Stand a hatchet's reach from the trunk, on the side you came from.
    const stand = new THREE.Vector3(t.x, 0, t.z).addScaledVector(away, -(Math.max(0.15, t.radius) + 0.75));
    // It goes away from you, give or take: lean and the hinge decide the rest.
    const dir = away.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), this.rng.range(-0.3, 0.3));
    const pivot = new THREE.Group();
    pivot.position.set(t.x, t.y + CUT_H, t.z);
    const obj = g.world.forest.treeObject(t);
    obj.position.y = -CUT_H;
    pivot.add(obj);
    this.group.add(pivot);
    g.world.fellTree(t); // the forest stops drawing it; the stand-in takes over in the same frame
    this.ensureFx();
    this.felling = {
      t, stage: 'chop', time: 0, chopT: SWING * 0.15, swings, hits: 0, pivot, obj, dir,
      axis: new THREE.Vector3(dir.z, 0, -dir.x), theta: 0, omega: 0, shake: 0, swished: false, bounces: 0, stand, then,
    };
  }

  /** After the bucking: the trunk is gone (cut up and carried), the stump stays. */
  private clearFelled() {
    const f = this.felling;
    if (!f) return;
    this.g.world.forest.disposeTreeObject(f.pivot);
    this.felling = null;
  }

  private ensureFx() {
    if (this.snowFx) return;
    const c = document.createElement('canvas');
    c.width = c.height = 32;
    const cx = c.getContext('2d')!;
    const grd = cx.createRadialGradient(16, 16, 1, 16, 16, 15);
    grd.addColorStop(0, 'rgba(255,255,255,1)');
    grd.addColorStop(0.5, 'rgba(255,255,255,0.55)');
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    cx.fillStyle = grd;
    cx.fillRect(0, 0, 32, 32);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.snowFx = new Particles(420, 0.75, tex, 1.2, 1.6, 0.32);
    this.chipFx = new Particles(120, 0.07, tex, 9.8, 0.4);
    this.group.add(this.snowFx.points, this.chipFx.points);
  }

  private updateFelling(dt: number) {
    const f = this.felling;
    const g = this.g;
    const light = 0.25 + 0.75 * (1 - g.env.darkness());
    this.snowFx?.update(dt, light);
    this.chipFx?.update(dt, light);
    if (!f) return;
    f.time += dt;
    const t = f.t;
    const H = Math.max(2, t.height - CUT_H);
    if (f.stage === 'chop') {
      // Step in to the trunk.
      const p = g.player.position;
      const k = Math.min(1, dt * 5);
      p.x += (f.stand.x - p.x) * k;
      p.z += (f.stand.z - p.z) * k;
      const before = (f.chopT % SWING) / SWING;
      f.chopT += dt;
      const after = (f.chopT % SWING) / SWING;
      const crossed = before < SWING_HIT ? after >= SWING_HIT || after < before : false;
      if (crossed) {
        f.hits++;
        g.audio.chop();
        f.shake = Math.min(0.02, 0.05 / H);
        // Chips fly out of the kerf toward you, a little snow shakes down off the crown.
        const toYou = f.dir.clone().negate();
        const kerf = new THREE.Vector3(t.x, t.y + CUT_H + 0.05, t.z).addScaledVector(toYou, Math.max(0.12, t.radius));
        const wood = new THREE.Color(t.species === 'snag' ? 0xd9cdb6 : 0xe8d9a8);
        for (let i = 0; i < 9; i++) {
          const v = toYou.clone().multiplyScalar(this.rng.range(1.2, 3)).add(new THREE.Vector3(this.rng.range(-1.2, 1.2), this.rng.range(1, 3), this.rng.range(-1.2, 1.2)));
          this.chipFx!.emit(kerf, v, this.rng.range(0.5, 0.9), wood);
        }
        if (t.species !== 'snag') {
          for (let i = 0; i < 6; i++) {
            const at = new THREE.Vector3(t.x + this.rng.range(-1, 1), t.y + H * this.rng.range(0.4, 0.95), t.z + this.rng.range(-1, 1));
            this.snowFx!.emit(at, new THREE.Vector3(0, -0.3, 0), this.rng.range(1, 1.8), new THREE.Color(0xeef2f7));
          }
        }
        if (f.hits >= f.swings) {
          f.stage = 'lean';
          f.time = 0;
          g.audio.treeCrack();
          this.placeStump(t);
        }
      }
    } else if (f.stage === 'lean') {
      // The hinge holds for a moment, then lets go.
      f.theta = 0.035 * smooth(0, 0.9, f.time);
      if (f.time > 0.9) {
        f.stage = 'fall';
        f.time = 0;
        f.omega = 0.12;
      }
    } else if (f.stage === 'down' && f.omega === 0) {
      // Lying in the snow. A moment to take it in, then the bucking.
      if (f.time > 1.6) {
        const then = f.then;
        f.then = () => {};
        then();
      }
    } else {
      // A pole pivoting on its stump: θ'' = (3g / 2L)·sinθ, with a little air drag.
      const alpha = ((3 * 9.81) / (2 * H)) * Math.sin(f.theta) - f.omega * 0.15;
      f.omega += alpha * dt;
      f.theta += f.omega * dt;
      if (!f.swished && f.theta > 0.6) {
        f.swished = true;
        if (t.species !== 'snag') g.audio.treeSwish(Math.min(1, H / 12));
      }
      // Has the trunk reached the snow? Test points along it against the ground there.
      const hit = this.trunkContact(f, H);
      if (hit && f.omega > 0) {
        const speed = f.omega;
        f.theta = hit;
        if (f.bounces === 0) this.landed(f, H, speed);
        f.bounces++;
        f.omega = f.bounces < 3 && speed > 0.25 ? -speed * 0.16 : 0;
        if (f.stage === 'fall') {
          f.stage = 'down';
          f.time = 0;
        }
      }
    }
    // Pose: the fall plus the wobble from the last hit.
    f.shake *= Math.exp(-dt * 7);
    const wobble = f.shake * Math.sin(f.time * 38);
    f.pivot.quaternion.setFromAxisAngle(f.axis, f.theta + wobble);
  }

  /** The angle at which the trunk touches the snow now, or 0 if it is still clear. */
  private trunkContact(f: Felling, H: number): number {
    const world = this.g.world;
    const base = f.pivot.position;
    const up = new THREE.Vector3();
    for (const s of [1, 0.75, 0.5]) {
      up.set(0, s * H, 0).applyAxisAngle(f.axis, f.theta);
      const x = base.x + up.x;
      const z = base.z + up.z;
      const clear = base.y + up.y - world.groundHeight(x, z);
      const r = Math.max(0.05, f.t.radius * (1 - s * 0.7));
      if (clear < r) {
        // Back off to the angle where this point just rests on the snow.
        const drop = r - clear;
        return f.theta - drop / Math.max(0.5, s * H);
      }
    }
    return 0;
  }

  /** The tree has hit the ground: thump, powder thrown up along the trunk. */
  private landed(f: Felling, H: number, speed: number) {
    const g = this.g;
    const t = f.t;
    g.audio.treeThud(Math.min(1, (H / 12) * Math.min(1, speed / 1.2)));
    const white = new THREE.Color(0xf2f5f9);
    const n = Math.round(Math.min(140, 30 + H * 8));
    for (let i = 0; i < n; i++) {
      const s = this.rng.range(0.08, 1);
      const at = new THREE.Vector3(0, s * H, 0).applyAxisAngle(f.axis, f.theta).add(f.pivot.position);
      at.y = g.world.groundHeight(at.x, at.z) + 0.1;
      const side = new THREE.Vector3(f.axis.x, 0, f.axis.z).multiplyScalar(this.rng.range(-2.5, 2.5));
      const v = side.add(new THREE.Vector3(0, this.rng.range(0.6, 3) * (t.species === 'snag' ? 0.8 : 1), 0)).addScaledVector(f.dir, this.rng.range(0, 1.5));
      at.addScaledVector(new THREE.Vector3(f.axis.x, 0, f.axis.z), this.rng.range(-0.5, 0.5));
      this.snowFx!.emit(at, v, this.rng.range(1.2, 2.6), white);
    }
    if (t.species !== 'snag') {
      // The crown's load of snow, shaken off in the air as it comes down.
      for (let i = 0; i < 40; i++) {
        const at = new THREE.Vector3(this.rng.range(-0.8, 0.8), this.rng.range(0.5, 1) * H, this.rng.range(-0.8, 0.8)).applyAxisAngle(f.axis, f.theta).add(f.pivot.position);
        at.y = Math.max(at.y, g.world.groundHeight(at.x, at.z) + 0.6);
        this.snowFx!.emit(at, new THREE.Vector3(this.rng.range(-0.5, 0.5), this.rng.range(0.6, 2), this.rng.range(-0.5, 0.5)), this.rng.range(1.5, 2.8), white);
      }
    }
  }

  private fell(t: TreeInstance) {
    this.g.world.fellTree(t);
    this.placeStump(t);
  }

  private placeStump(t: TreeInstance) {
    if (this.stump) {
      const s = this.stump.clone(true);
      const w = (this.stump.userData.width as number) || 0.6;
      s.scale.setScalar(Math.max(0.25, (Math.max(t.radius, 0.06) * 2.6) / w));
      s.scale.y *= 0.8;
      s.position.set(t.x, t.y - 0.05, t.z);
      s.rotation.y = t.rot;
      this.group.add(s);
      // On a slope the stump sits at its lowest ground, so its downhill side is not in the air.
      settle(s, (x, z) => this.g.world.groundHeight(x, z), 'sink');
      s.position.y -= 0.05;
    }
  }

  /** Trees felled so far (positions), for a checkpoint. */
  felledTrees(): [number, number][] {
    return this.g.world.forest.trees.filter((t) => t.felled).map((t) => [t.x, t.z]);
  }

  /** Fells the trees at these positions again (continuing from a checkpoint), stumps and all. */
  restoreFelled(list: [number, number][]) {
    for (const [x, z] of list) {
      const t = this.g.world.forest.trees.find((u) => !u.felled && Math.abs(u.x - x) < 0.01 && Math.abs(u.z - z) < 0.01);
      if (t) this.fell(t);
    }
  }

  /** Timed work for other systems (butchering). */
  timedWork(minutes: number, fn: () => void) {
    this.timed(minutes, fn);
  }

  /** Fade out, pass game time, then run `fn`. */
  private timed(minutes: number, fn: () => void) {
    const g = this.g;
    g.pauseForModal();
    g.screens.setFade(1, 0.5);
    window.setTimeout(() => {
      g.env.skip(minutes);
      this.m.passTime(minutes / 60);
      fn();
      g.screens.setFade(0, 0.8);
      g.resumeFromModal();
    }, 550);
  }

  /* --------------------------------------------------------------- Campfire */
  /** Called from the match tin (hotbar or backpack). */
  buildFire(): string | null {
    const g = this.g;
    const inv = g.inventory;
    const p = g.player.position;
    if (g.sheltered) return 'Not indoors. Build the fire outside, in the open.';
    if (g.player.waterDepth > 0.02 || g.player.platformTag) return 'You need solid ground under the snow, not water or a bridge.';
    const missing: string[] = [];
    if (!inv.has('kindling')) missing.push('kindling (snap dead twigs off trees)');
    if (!inv.has('firewood')) missing.push('firewood (fell a dead spruce with the hatchet, or take some from the cabin woodpile)');
    if (missing.length) return `A fire needs tinder, kindling and fuel. Still missing: ${missing.join('; ')}.`;
    const dir = new THREE.Vector3();
    g.camera.getWorldDirection(dir);
    dir.y = 0;
    dir.normalize();
    const pos = p.clone().addScaledVector(dir, 1.5);
    if (this.treesNear(pos.x, pos.z, 1.4).length) return 'Too close to a tree trunk. Find a little open ground.';
    if (this.fires.some((f) => f.pos.distanceTo(pos) < 3)) return 'There is already a fire here.';
    if (g.world.structures.shelters.some((sh) => Math.hypot(pos.x - sh.x, pos.z - sh.z) < Math.max(sh.hx, sh.hz) + 1.5)) return 'Too close to the building. Move out into the open.';
    pos.y = g.world.hf.height(pos.x, pos.z);
    g.pauseForModal();
    const light = (base: boolean) => {
      g.resumeFromModal();
      this.timed(this.m.fineWork(base ? 20 : 10), () => {
        inv.remove('firekit', 1, 'used');
        inv.remove('kindling', 1, 'used');
        inv.remove('firewood', 1, 'used');
        if (base) inv.remove('greenpoles', 1, 'used');
        const f = this.makeFire(pos, base);
        f.fuel = FIRE_LOAD_HOURS;
        if (!this.flags.baseRecorded) {
          this.flags.baseRecorded = true;
          f.decisionId = g.decisions.record('fire-base', base ? 'base' : 'snow').id;
        }
        g.hud.notify(base ? 'The fire is going on its pole base · about 1.5 h per armload' : 'The fire is going, straight on the snow');
        if (!this.flags.firstFireTold) {
          this.flags.firstFireTold = true;
          this.m.thought(base ? 'Heat on my face. Keep it fed, and stay close.' : 'It is catching, but the snow under it is already turning to slush.', 4500);
        }
      });
    };
    const hasBase = inv.has('greenpoles');
    g.modals.dialog('Build a fire', [
      'Tinder from the tin, then kindling, then the firewood on top.',
      hasBase ? 'You have green poles to lay side by side on the snow as a base.' : 'You have no base. A fire laid straight on snow melts its way down into it.',
    ], [['Tinder', `${inv.count('firekit')} left`], ['Kindling', String(inv.count('kindling'))], ['Firewood', String(inv.count('firewood'))], ['Green poles', String(inv.count('greenpoles'))]], hasBase
      ? [
          { label: 'Lay the pole base, then light it', primary: true, action: () => light(true) },
          { label: 'Light it straight on the snow', action: () => light(false) },
          { label: 'Not now', action: () => g.resumeFromModal() },
        ]
      : [
          { label: 'Light it straight on the snow', action: () => light(false) },
          { label: 'Not yet', primary: true, action: () => g.resumeFromModal() },
        ]);
    return null;
  }

  private makeFire(pos: THREE.Vector3, base: boolean): Campfire {
    const g = this.g;
    const id = `campfire-${this.fireCount++}`;
    const group = new THREE.Group();
    group.position.copy(pos);
    // Melted, sooty ring on the snow.
    // Draped over the ground, so it neither floats nor cuts into a slope.
    const ringGeo = new THREE.CircleGeometry(0.85, 24);
    ringGeo.rotateX(-Math.PI / 2);
    const rp = ringGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < rp.count; i++) rp.setY(i, g.world.groundHeight(pos.x + rp.getX(i), pos.z + rp.getZ(i)) - pos.y + 0.03);
    ringGeo.computeVertexNormals();
    const ring = new THREE.Mesh(ringGeo, new THREE.MeshStandardMaterial({ color: 0x2a2724, roughness: 1, transparent: true, opacity: 0.85, polygonOffset: true, polygonOffsetFactor: -2 }));
    group.add(ring);
    // The poles and wood lie on the slope; flames, light and smoke stay upright.
    const bed = new THREE.Group();
    bed.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), g.world.hf.normal(pos.x, pos.z));
    group.add(bed);
    const greenBark = new THREE.MeshStandardMaterial({ color: 0x4a4436, roughness: 0.9 });
    const deadBark = new THREE.MeshStandardMaterial({ color: 0x6f665b, roughness: 0.95 });
    const char = new THREE.MeshStandardMaterial({ color: 0x1b1816, roughness: 1 });
    let top = 0.05;
    if (base) {
      // Two layers of green poles, the top layer across the one below.
      for (let layer = 0; layer < 2; layer++) {
        for (let i = 0; i < 5; i++) {
          const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.04, 1.1, 7), greenBark);
          pole.rotation.z = Math.PI / 2;
          pole.rotation.y = layer ? Math.PI / 2 : 0;
          const o = (i - 2) * 0.085;
          if (layer) pole.position.set(o, 0.06 + layer * 0.075, 0);
          else pole.position.set(0, 0.06, o);
          pole.castShadow = true;
          pole.receiveShadow = true;
          bed.add(pole);
        }
      }
      top = 0.2;
    }
    // Tepee of split wood.
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2;
      const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.03, 0.62, 6), i % 2 ? deadBark : char);
      stick.position.set(Math.cos(a) * 0.13, top + 0.25, Math.sin(a) * 0.13);
      stick.rotation.set(Math.sin(a) * 0.45, 0, -Math.cos(a) * 0.45);
      stick.castShadow = true;
      bed.add(stick);
    }
    const embers = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xff5a1a }));
    embers.position.y = top;
    embers.scale.y = 0.4;
    bed.add(embers);
    const flames: THREE.Mesh[] = [];
    for (let i = 0; i < 3; i++) {
      const fl = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 1.1), this.flameMat);
      fl.position.y = top + 0.5;
      fl.rotation.y = (i / 3) * Math.PI;
      fl.renderOrder = 3;
      group.add(fl);
      flames.push(fl);
    }
    const light = new THREE.PointLight(0xff8a3c, 0, 16, 2);
    light.position.y = top + 0.6;
    group.add(light);
    const smoke: THREE.Sprite[] = [];
    for (let i = 0; i < 7; i++) {
      const sp = new THREE.Sprite(this.smokeMat.clone());
      sp.userData.phase = i / 7;
      group.add(sp);
      smoke.push(sp);
    }
    this.group.add(group);
    const f: Campfire = { id, pos: pos.clone(), base, fuel: 0, lit: true, group, flames, embers, light, smoke, age: 0, sankRecorded: false };
    this.fires.push(f);
    g.interactions.add({
      id, position: pos.clone().add(new THREE.Vector3(0, 0.35, 0)), radius: 0.6, reach: 2.6,
      enabled: () => this.firePrompt(f) !== null,
      prompt: () => this.firePrompt(f),
      action: () => this.fireAction(f),
    });
    g.interactions.add({
      id: `${id}-pot`, position: pos.clone().add(new THREE.Vector3(0, 0.75, 0)), radius: 0.3, reach: 2.6,
      enabled: () => f.lit && g.inventory.has('campstove') && g.inventory.has('water') && g.inventory.water.liters < 0.95,
      prompt: () => 'Melt snow in the pot over the fire (about 20 min)',
      action: () => this.timed(20, () => {
        g.inventory.water.liters = 1;
        g.inventory.water.treated = true;
        this.m.warmWater = 1;
        g.hud.notify(`Melted a liter of snow over the fire · ${g.env.clock()}`);
        this.m.recordMelt('campfire');
      }),
    });
    return f;
  }

  private firePrompt(f: Campfire): string | null {
    const inv = this.g.inventory;
    if (f.lit) {
      const raw = this.m.rawFood();
      if (raw) return `Cook the ${raw.name} over the fire (about 40 min)`;
      if (inv.has('firewood')) return `Add firewood (${inv.count('firewood')}) · about ${this.fuelText(f.fuel)} left`;
      return `Campfire · about ${this.fuelText(f.fuel)} left`;
    }
    if (inv.has('firekit') && inv.has('kindling') && inv.has('firewood')) return f.base ? 'Relight the fire on its pole base' : 'Relight the fire';
    return 'Burned out (needs tinder, kindling and firewood)';
  }

  private fuelText(h: number) {
    return h >= 1 ? `${h.toFixed(1)} h` : `${Math.max(1, Math.round(h * 60))} min`;
  }

  private fireAction(f: Campfire) {
    const g = this.g;
    const inv = g.inventory;
    const raw = this.m.rawFood();
    if (f.lit && raw) {
      this.timed(40, () => {
        inv.remove(raw.raw, 1, 'used');
        this.m.give(raw.cooked, 1, 'cooked');
        g.hud.notify(`Cooked the ${raw.name} all the way through`);
      });
      return;
    }
    if (f.lit && inv.has('firewood')) {
      inv.remove('firewood', 1, 'used');
      f.fuel += FIRE_LOAD_HOURS;
      g.audio.crackle(1);
      g.hud.notify(`Firewood added · about ${this.fuelText(f.fuel)} of fire`);
      return;
    }
    if (!f.lit && inv.has('firekit') && inv.has('kindling') && inv.has('firewood')) {
      this.timed(this.m.fineWork(10), () => {
        inv.remove('firekit', 1, 'used');
        inv.remove('kindling', 1, 'used');
        inv.remove('firewood', 1, 'used');
        f.fuel = FIRE_LOAD_HOURS;
        f.lit = true;
        f.age = 0;
        g.hud.notify('The fire is going again');
      });
      return;
    }
    if (f.lit) this.m.thought('It needs more wood soon: a dead spruce, or the woodpile by the cabin.', 4000);
  }

  /** Burn fuel over `hours` of game time (also used when time is skipped). */
  burnFires(hours: number) {
    const w = this.g.env.w;
    for (const f of this.fires) {
      if (!f.lit) continue;
      const rate = (f.base ? 1 : NO_BASE_BURN) * (1 + w.wind * 0.25 + w.snow * 0.2);
      f.fuel -= hours * rate;
      if (f.fuel <= 0) {
        f.fuel = 0;
        f.lit = false;
        this.g.hud.notify(f.base ? 'The campfire has burned down' : 'The fire has sunk into the snow and gone out');
        if (!f.base && !f.sankRecorded) {
          f.sankRecorded = true;
          this.g.decisions.link(f.decisionId ?? this.g.decisions.last('fire-base')?.id, 'The fire melted down into the snow and went out within minutes.', 'delayed');
        }
      }
    }
  }

  /** Heat reaching a point from the nearest lit fire, 0..1 (wind steals most of it). */
  heatAt(p: THREE.Vector3): number {
    let best = 0;
    const w = this.g.env.w;
    for (const f of this.fires) {
      if (!f.lit) continue;
      const d = Math.hypot(p.x - f.pos.x, p.z - f.pos.z);
      const build = smooth(0, 10, f.age);
      const h = (1 - smooth(1.0, 4.2, d)) * (f.base ? 1 : 0.55) * (1 - Math.min(0.55, w.wind * 0.4)) * build;
      best = Math.max(best, h);
    }
    return best;
  }

  /** Distance to the nearest burning fire (for its crackle), or Infinity. */
  nearestFire(p: THREE.Vector3): number {
    let d = Infinity;
    for (const f of this.fires) if (f.lit) d = Math.min(d, f.pos.distanceTo(p));
    return d;
  }

  /* ----------------------------------------------------------------- Snares */
  private onRun() {
    const g = this.g;
    const p = this.targetRun;
    if (!p) return;
    if (!g.inventory.has('snare')) {
      this.m.thought(this.flags.runSeen ? 'A hare run. With snare wire, this is where a snare would go.' : 'Fresh hare tracks, packed into a trail. Hares use the same runs again and again.', 4500);
      this.flags.runSeen = true;
      return;
    }
    g.inventory.remove('snare', 1, 'used');
    // Gameplay odds: a snare on an active run catches within a few game hours, most of the time.
    const caught = this.rng.next() < 0.8;
    this.makeSnare(p, caught ? g.env.time + this.rng.range(45, 150) : Infinity);
    g.audio.pickup();
    g.hud.notify('Snare set across the run · check back in a few hours');
    if (!this.flags.snareRecorded) {
      this.flags.snareRecorded = true;
      g.decisions.record('snare-set', g.decisions.has('fire-base') ? 'after-fire' : 'before-fire');
    }
  }

  private makeSnare(p: THREE.Vector3, catchAt: number): Snare {
    const g = this.g;
    const id = `snare-${this.snareCount++}`;
    const group = new THREE.Group();
    group.position.copy(p);
    const stake = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.015, 0.45, 5), new THREE.MeshStandardMaterial({ color: 0x5b4b3a, roughness: 1 }));
    stake.position.set(0.18, 0.2, 0);
    const loop = new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.0025, 4, 20), new THREE.MeshStandardMaterial({ color: 0xb08d3c, roughness: 0.4, metalness: 0.9 }));
    loop.position.set(0, 0.13, 0);
    const wire = new THREE.Mesh(new THREE.CylinderGeometry(0.002, 0.002, 0.2, 3), loop.material);
    wire.rotation.z = Math.PI / 2;
    wire.position.set(0.09, 0.2, 0);
    let hare: THREE.Object3D;
    const model = this.m.wild?.hareProp();
    if (model) {
      hare = model;
      hare.rotation.z = Math.PI / 2;
      hare.position.set(-0.05, 0.1, 0);
    } else {
      hare = new THREE.Mesh(new THREE.CapsuleGeometry(0.09, 0.28, 4, 8), new THREE.MeshStandardMaterial({ color: 0xf2f2ee, roughness: 0.95 }));
      hare.rotation.z = Math.PI / 2;
      hare.position.set(-0.1, 0.08, 0);
    }
    hare.visible = false;
    group.add(stake, loop, wire, hare);
    // Lie along the run (the nearest point of any run: a restored snare has a copied position).
    let run: HareRun | undefined;
    let i = -1;
    let best = 2;
    for (const r of this.runs)
      r.pts.forEach((q, k) => {
        const d = q.distanceTo(p);
        if (d < best) [best, run, i] = [d, r, k];
      });
    if (run) {
      const a = run.pts[Math.max(0, i - 1)];
      const b = run.pts[Math.min(run.pts.length - 1, i + 1)];
      group.rotation.y = Math.atan2(b.x - a.x, b.z - a.z);
    }
    this.group.add(group);
    const sn: Snare = { id, pos: p.clone(), catchAt, group, hare };
    this.snares.push(sn);
    g.interactions.add({
      id, position: p.clone().add(new THREE.Vector3(0, 0.15, 0)), radius: 0.4, reach: 2.4,
      enabled: () => true,
      prompt: () => (g.env.time >= sn.catchAt ? 'A hare is in the snare: take it' : 'Check the snare'),
      action: () => this.checkSnare(sn),
    });
    return sn;
  }

  /** Campfires and set snares, for a checkpoint (JSON has no Infinity: an empty snare is null). */
  snapshotCamp() {
    return {
      fires: this.fires.map((f) => ({ x: f.pos.x, y: f.pos.y, z: f.pos.z, base: f.base, fuel: f.fuel, lit: f.lit, sank: f.sankRecorded, decisionId: f.decisionId })),
      snares: this.snares.map((s) => ({ x: s.pos.x, y: s.pos.y, z: s.pos.z, catchAt: Number.isFinite(s.catchAt) ? s.catchAt : null })),
    };
  }

  /** Puts saved campfires and snares back (continuing from a checkpoint). */
  restoreCamp(c: ReturnType<Bushcraft['snapshotCamp']> | undefined) {
    if (!c) return;
    for (const s of c.fires) {
      const f = this.makeFire(new THREE.Vector3(s.x, s.y, s.z), s.base);
      f.fuel = s.fuel;
      f.lit = s.lit;
      f.sankRecorded = s.sank;
      f.decisionId = s.decisionId;
      f.age = 10; // already burning, no build-up
    }
    for (const s of c.snares) this.makeSnare(new THREE.Vector3(s.x, s.y, s.z), s.catchAt ?? Infinity);
  }

  private checkSnare(sn: Snare) {
    const g = this.g;
    if (g.env.time < sn.catchAt) {
      this.m.thought(sn.catchAt === Infinity && g.env.time > 24 * 60 + 9 * 60 ? 'Still empty. Snares do not always catch.' : 'Nothing yet. Leave it and come back later.', 3500);
      return;
    }
    this.m.give('hare', 1, 'snared');
    this.m.give('snare', 1, 'recovered');
    g.interactions.remove(sn.id);
    sn.group.removeFromParent();
    this.snares.splice(this.snares.indexOf(sn), 1);
    g.audio.pickup();
    g.hud.notify('Snowshoe hare added · cook it thoroughly before eating');
  }

  /* ----------------------------------------------------------------- Update */
  update(dt: number) {
    const g = this.g;
    const t = g.realSeconds;
    this.updateFelling(dt);
    this.flameMat.uniforms.uTime.value = t;
    this.burnFires((dt * GAME_MINUTES_PER_SECOND) / 60);
    for (const f of this.fires) {
      f.age += dt;
      const build = f.lit ? smooth(0, 6, f.age) : 0;
      const sinking = !f.base && f.lit ? 0.55 + 0.45 * Math.min(1, f.fuel / FIRE_LOAD_HOURS) : 1;
      const power = build * sinking * (0.75 + Math.min(1, f.fuel) * 0.25);
      for (const fl of f.flames) {
        fl.visible = power > 0.02;
        fl.scale.set(0.7 + power * 0.4, 0.4 + power * 0.8 + Math.sin(t * 9 + fl.rotation.y * 3) * 0.05, 1);
      }
      this.flameMat.uniforms.uPower.value = 1;
      (f.embers.material as THREE.MeshBasicMaterial).color.setRGB(0.25 + 0.75 * Math.max(power, f.lit ? 0.4 : 0.05), 0.08 + 0.25 * power, 0.02);
      f.light.intensity = power * (9 + Math.sin(t * 13 + f.pos.x) * 1.2 + Math.random() * 1.6);
      for (const sp of f.smoke) {
        const ph = (sp.userData.phase + t * 0.09) % 1;
        const drift = g.env.w.wind * ph * 2.5;
        sp.position.set(drift + Math.sin(ph * 6 + sp.userData.phase * 9) * 0.15, 0.9 + ph * 4.5, Math.cos(ph * 5) * 0.1);
        sp.scale.setScalar(0.4 + ph * 2.4);
        (sp.material as THREE.SpriteMaterial).opacity = f.lit ? 0.22 * Math.sin(ph * Math.PI) * build : 0;
      }
    }
    for (const sn of this.snares) sn.hare.visible = g.env.time >= sn.catchAt;

    // Which tree / run is the player looking at? Looking down at a run beats the trees around it.
    const cam = g.camera;
    const o = cam.getWorldPosition(_o);
    const d = cam.getWorldDirection(_d);
    this.targetRun = null;
    let bestRun = 2.6;
    for (const run of this.runs) {
      const a = run.pts[0];
      if (Math.hypot(a.x - o.x, a.z - o.z) > 40) continue;
      for (const p of run.pts) {
        const dd = Math.hypot(p.x - o.x, p.z - o.z);
        if (dd < bestRun && !this.snares.some((s) => s.pos.distanceTo(p) < 4)) {
          _t.set(p.x - o.x, p.y - o.y, p.z - o.z);
          if (_t.dot(d) / Math.max(0.01, _t.length()) < 0.75) continue;
          bestRun = dd;
          this.targetRun = p;
        }
      }
    }
    if (this.targetRun) this.runIt.position.copy(this.targetRun);
    else this.runIt.position.set(0, -1e4, 0);
    this.target = null;
    let best = Infinity;
    for (const tr of this.felling || (this.targetRun && d.y < -0.3) ? [] : this.treesNear(o.x, o.z, 3)) {
      const ty = Math.min(o.y, tr.y + 1.4);
      _t.set(tr.x - o.x, ty - o.y, tr.z - o.z);
      const along = _t.dot(d);
      if (along < 0.2) continue;
      const perp = Math.sqrt(Math.max(0, _t.lengthSq() - along * along));
      const r = Math.max(0.15, tr.radius);
      if (perp > r + 0.35) continue;
      const score = perp / (r + 0.35) + along * 0.2;
      if (score < best) {
        best = score;
        this.target = tr;
        this.treeIt.position.set(tr.x, ty, tr.z);
        this.treeIt.radius = r + 0.35;
      }
    }
    if (!this.target) this.treeIt.position.set(0, -1e4, 0);
  }

  dispose() {
    if (this.felling) this.g.world.forest.disposeTreeObject(this.felling.pivot);
    this.felling = null;
    this.snowFx?.dispose();
    this.chipFx?.dispose();
    this.group.removeFromParent();
    this.flameMat.dispose();
  }
}

const _o = new THREE.Vector3();
const _d = new THREE.Vector3();
const _t = new THREE.Vector3();
