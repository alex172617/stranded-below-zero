/**
 * Wildlife of the interior Alaskan winter (choices checked against ADF&G
 * profiles, see SOURCES.md): moose browsing in the river willows, a small
 * band of caribou on open ground, snowshoe hares on their runs, and one
 * grizzly. Most bears are denned up in winter, but a bear disturbed in its
 * den may leave it (USFWS), and one has: it roams the slopes near its den,
 * short-tempered. There are no deer (coastal Southeast Alaska only).
 *
 * The models are built in Blender by scripts/blender/animals.py; AnimalPose.ts
 * layers warning, strike, brake, bite and sniff poses over their clips.
 * Animals speed up and brake instead of starting and stopping dead.
 *
 * The moose follows ADF&G's "What to Do About Aggressive Moose": it stops
 * feeding, lays its ears back and walks slowly toward you when you crowd it;
 * most charges are bluffs that stop short; it does not chase far, and you can
 * get round a tree faster than it can. If it knocks you down it strikes and
 * stomps: curl up (C) and hold still and it moves off, but get up before it is
 * a safe distance away and it may come back.
 *
 * The bear follows ADF&G and the NPS: don't run (you can't outrun it, and
 * running sets it chasing); face it and back away slowly, and if it follows,
 * stop and hold your ground; a bluff charge stops a few feet short and the
 * bear turns away. If it makes contact you are knocked down: play dead (C,
 * keep still) and a defensive attack ends; struggling keeps it going; if the
 * attack goes on, fight back (E or left click). Move before it has left and it may
 * return. Animals can be shot with the station rifle (Hunting.ts). Distances,
 * timings and damage are game values.
 */
import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import type { Game } from '../core/Game';
import type { Mission } from './Mission';
import type { Bushcraft } from './Bushcraft';
import { LANDMARKS, riverSignedDistance, trailDistance } from '../world/Layout';
import { Random } from '../core/Random';
import { addSnow } from '../rendering/Shared';
import { settle } from '../world/Settle';
import { PoseLayer, type Act, STRIKE_PERIOD, STRIKE_HIT, BITE_PERIOD, BITE_HIT, DOWN_TIME, downCurve } from './AnimalPose';

type Kind = 'moose' | 'caribou' | 'hare' | 'grizzly';
type Mode = 'idle' | 'graze' | 'walk' | 'flee' | 'alert' | 'charge' | 'bluff' | 'maul' | 'leave';

interface Gait {
  duration: number;
  stride: number;
}

export interface Animal {
  kind: Kind;
  obj: THREE.Object3D;
  mixer: THREE.AnimationMixer | null;
  actions: Partial<Record<string, THREE.AnimationAction>>;
  current: string;
  pos: THREE.Vector3;
  yaw: number;
  home: THREE.Vector3;
  target: THREE.Vector3 | null;
  mode: Mode;
  /** Seconds left in the current mode. */
  timer: number;
  /** The speed it wants (m/s); `vel` is the speed it is moving at, which follows. */
  speed: number;
  vel: number;
  /** Procedural poses over the clips (moose and bear). */
  pose?: PoseLayer;
  /** Hares: which run they live on, and where on it. */
  run?: THREE.Vector3[];
  runIdx?: number;
  /** Moose: how long the player has been too close. */
  crowd: number;
  chargeT: number;
  /** Herd index (caribou). */
  herd?: number;
  /** Hit points (game value); wounded animals bleed and leave a trail in the snow. */
  hp: number;
  bleed: number;
  dead: boolean;
  /** Seconds left running on a fatal hit before it falls. */
  dying: number;
  /** Going down after a fatal hit (0..1 over DOWN_TIME): stumble, legs fold, onto its chest, onto its side. */
  fall: number;
  /** Which way it rolls when it goes down: +1 onto its left side (legs to its right), -1 onto its right. */
  rollSide: number;
  /** Butchered and covered over with snow. */
  covered: boolean;
  lastDrop: THREE.Vector3;
}

/** Walking / running speeds (m/s). Gameplay values. */
const SPEED: Record<Kind, { walk: number; run: number }> = {
  moose: { walk: 1.25, run: 7 },
  caribou: { walk: 1.2, run: 6.5 },
  hare: { walk: 0, run: 4 },
  grizzly: { walk: 1.2, run: 8.5 },
};
/** How fast they speed up and brake (m/s per second). Gameplay values. */
const ACCEL: Record<Kind, number> = { moose: 5, caribou: 6, hare: 40, grizzly: 8 };
const DECEL: Record<Kind, number> = { moose: 7, caribou: 8, hare: 40, grizzly: 10 };
const RADIUS: Record<Kind, number> = { moose: 0.9, caribou: 0.6, hare: 0.15, grizzly: 0.7 };
/** Hit points, and damage from a hit in the heart and lungs or elsewhere in the body (game values). */
const HP: Record<Kind, number> = { moose: 100, caribou: 60, hare: 1, grizzly: 150 };
const DAMAGE = { vital: 100, body: 35 };
const GRIZZLY_VITAL = 80;
/** A hare's body for lying down (hares are not shot, but one may be killed). */
const HARE_SHAPE = { c: [0, 0.13, 0] as [number, number, number], half: [0.07, 0.09, 0.18] as [number, number, number] };
/**
 * Hit shapes in the animal's own frame (x right, y up, z forward, metres from
 * the feet): the body as an ellipsoid, the heart and lungs as a sphere just
 * behind the front leg. Sized to the Blender models (see animals.py).
 */
const SHAPE: Partial<Record<Kind, { c: [number, number, number]; half: [number, number, number]; vital: [number, number, number]; r: number }>> = {
  moose: { c: [0, 1.42, 0.04], half: [0.33, 0.46, 0.86], vital: [0, 1.32, 0.38], r: 0.27 },
  caribou: { c: [0, 0.8, 0.0], half: [0.22, 0.26, 0.5], vital: [0, 0.76, 0.22], r: 0.17 },
  grizzly: { c: [0, 0.74, -0.04], half: [0.33, 0.34, 0.68], vital: [0, 0.68, 0.3], r: 0.21 },
};

export class Wildlife {
  readonly animals: Animal[] = [];
  private group = new THREE.Group();
  private gaits: Record<string, Record<string, Gait>> = {};
  private rng: Random;
  private told = { alert: false, signs: false, caribou: false, hare: false };
  private moose = { recorded: false, alerted: false, bluff: false, stopAt: 5, stampT: 0, blockT: 0, from: new THREE.Vector3(), still: 0, safeTold: false, coverTold: false, lastD: 0, graceT: 0 };
  /** Shared state of each caribou band: a flee direction and timer. */
  private herds: { fleeTo: THREE.Vector3 | null; t: number }[] = [];
  private hareGltf: GLTF | null = null;
  /** Blood drops in the snow from wounded animals. */
  private blood!: THREE.InstancedMesh;
  private bloodN = 0;
  private bear = {
    told: false, recorded: false, bluffed: false, calm: 0, mauls: 0, still: 0, hit: 0, lastDist: 0, huff: 0,
    /** Bluff: 0 the rush, 1 stopped short, 2 turning away. */
    stage: 0, stopAt: 3, held: 0,
    /** Following you while you back away (seconds left), how many times, and how long you have held your ground. */
    follow: 0, follows: 0, heldT: 0, followTold: false,
    fight: 0, prolongTold: false, safeTold: false,
  };
  /** The animal that has knocked the player down (they lie in the snow until they get up). */
  downed: Animal | null = null;
  private den: THREE.Vector3 | null = null;

  /** A still hare model (for a snare), or null if the model is missing. */
  hareProp(): THREE.Object3D | null {
    return this.hareGltf ? this.prepare(this.hareGltf) : null;
  }

  constructor(private g: Game, private m: Mission) {
    this.rng = new Random(g.world.seed * 13 + 77);
  }

  private bush: Bushcraft | null = null;

  async setup(bush: Bushcraft) {
    const g = this.g;
    this.bush = bush;
    this.group.name = 'wildlife';
    g.scene.add(this.group);
    try {
      const r = await fetch(`${import.meta.env.BASE_URL}assets/models/animals.json`);
      if (r.ok) this.gaits = await r.json();
    } catch {
      /* gaits fall back to defaults below */
    }
    const [moose, caribou, hare, grizzly] = await Promise.all([g.assets.gltf('moose'), g.assets.gltf('caribou'), g.assets.gltf('hare'), g.assets.gltf('grizzly')]);
    this.hareGltf = hare;
    const bloodMat = new THREE.MeshStandardMaterial({ color: 0x6e0f0c, roughness: 0.55, polygonOffset: true, polygonOffsetFactor: -2 });
    this.blood = new THREE.InstancedMesh(new THREE.CircleGeometry(0.06, 7).rotateX(-Math.PI / 2), bloodMat, 600);
    this.blood.count = 0;
    this.blood.frustumCulled = false;
    this.blood.receiveShadow = true;
    this.group.add(this.blood);

    // Moose: in the willows along the river, away from the crossings and buildings.
    if (moose) {
      const spots = this.findSpots(2, (x, z) => {
        const rd = Math.abs(riverSignedDistance(x, z));
        return rd > 6 && rd < 22 && trailDistance(x, z).d > 10 && this.clearOfLandmarks(x, z, 25);
      }, 70);
      for (const s of spots) this.spawn('moose', moose, s);
    }
    // Caribou: a small band on the most open ground in the valley.
    if (caribou) {
      const spots = this.findSpots(1, (x, z) => this.openness(x, z) && trailDistance(x, z).d > 12 && this.clearOfLandmarks(x, z, 35) && Math.abs(riverSignedDistance(x, z)) > 15, 0, 1500);
      for (const s of spots) {
        this.herds.push({ fleeTo: null, t: 0 });
        const n = 6;
        for (let i = 0; i < n; i++) {
          const p = new THREE.Vector3(s.x + this.rng.range(-12, 12), 0, s.z + this.rng.range(-12, 12));
          const a = this.spawn('caribou', caribou, p);
          a.herd = this.herds.length - 1;
        }
      }
    }
    // The grizzly: out of its den on a slope well away from the trails and the station.
    if (grizzly) {
      const hf = g.world.hf;
      const spots = this.findSpots(1, (x, z) => {
        const n = hf.normal(x, z);
        return n.y < 0.95 && n.y > 0.8 && trailDistance(x, z).d > 30 && this.clearOfLandmarks(x, z, 70) && Math.abs(riverSignedDistance(x, z)) > 25;
      }, 0, 3000);
      if (spots[0]) {
        this.den = spots[0].clone();
        this.buildDen(this.den);
        const start = this.den.clone().add(new THREE.Vector3(this.rng.range(-15, 15), 0, this.rng.range(-15, 15)));
        const b = this.spawn('grizzly', grizzly, start);
        b.home = this.den.clone();
        b.mode = 'walk';
        this.wanderTarget(b, 60);
      }
    }
    // Hares: a few on the snare runs (most active at dusk and dawn, but some are always about).
    if (hare) {
      for (let i = 0; i < bush.runs.length; i++) {
        if (i % 2 === 1 && i > 2) continue;
        const run = bush.runs[i].pts;
        const idx = this.rng.int(4, run.length - 5);
        const a = this.spawn('hare', hare, run[idx].clone());
        a.run = run;
        a.runIdx = idx;
      }
    }
  }

  private clearOfLandmarks(x: number, z: number, extra: number) {
    return !LANDMARKS.some((l) => Math.hypot(x - l.x, z - l.z) < l.clearRadius + extra);
  }

  /** Few trees within 18 m: open muskeg or a burn. */
  private openness(x: number, z: number) {
    return this.bush!.treesNear(x, z, 18).length < 6;
  }

  private findSpots(n: number, ok: (x: number, z: number) => boolean, minSep: number, tries = 800): THREE.Vector3[] {
    const out: THREE.Vector3[] = [];
    for (let i = 0; i < tries && out.length < n; i++) {
      const x = this.rng.range(-175, 175);
      const z = this.rng.range(-175, 175);
      if (!ok(x, z)) continue;
      if (out.some((p) => Math.hypot(p.x - x, p.z - z) < minSep)) continue;
      out.push(new THREE.Vector3(x, 0, z));
    }
    return out;
  }

  private prepare(gltf: GLTF): THREE.Object3D {
    const o = cloneSkinned(gltf.scene);
    o.traverse((c) => {
      if (c instanceof THREE.Mesh) {
        c.castShadow = true;
        c.receiveShadow = true;
        c.frustumCulled = false;
      }
    });
    return o;
  }

  private spawn(kind: Kind, gltf: GLTF, at: THREE.Vector3): Animal {
    const obj = this.prepare(gltf);
    const mixer = gltf.animations.length ? new THREE.AnimationMixer(obj) : null;
    const actions: Animal['actions'] = {};
    if (mixer) for (const clip of gltf.animations) actions[clip.name] = mixer.clipAction(clip);
    const pos = at.clone();
    pos.y = this.g.world.hf.height(pos.x, pos.z);
    const a: Animal = {
      kind, obj, mixer, actions, current: '', pos, yaw: this.rng.range(0, Math.PI * 2), home: pos.clone(), target: null,
      mode: kind === 'hare' ? 'idle' : 'graze', timer: this.rng.range(2, 10), speed: 0, vel: 0, crowd: 0, chargeT: 0,
      hp: HP[kind], bleed: 0, dead: false, dying: 0, fall: 0, rollSide: 1, covered: false, lastDrop: pos.clone(),
    };
    // Procedural poses: moose and bear for their warnings and attacks; all three for going down when shot.
    if (kind !== 'hare') a.pose = new PoseLayer(obj, kind);
    this.play(a, kind === 'hare' ? 'idle' : 'graze');
    a.mixer?.setTime(this.rng.range(0, 4));
    this.group.add(obj);
    this.animals.push(a);
    this.place(a);
    return a;
  }

  private play(a: Animal, name: string, fade = 0.35) {
    if (a.current === name) return;
    const next = a.actions[name] ?? a.actions.idle;
    if (!next) return;
    const prev = a.current ? a.actions[a.current] : undefined;
    next.reset().setEffectiveWeight(1).play();
    if (prev && prev !== next) prev.crossFadeTo(next, fade, false);
    a.current = name;
  }

  private gait(a: Animal, name: string): Gait {
    return this.gaits[a.kind]?.[name] ?? { duration: 1, stride: name === 'walk' ? 1.6 : 3.5 };
  }

  /** Match animation playback to ground speed so feet do not slide. */
  private syncGait(a: Animal, name: string) {
    const act = a.actions[name];
    if (!act) return;
    const gt = this.gait(a, name);
    act.timeScale = gt.stride > 0 ? Math.max(0.3, Math.min(3, (Math.max(a.vel, a.speed * 0.25) * gt.duration) / gt.stride)) : 1;
  }

  /** Move at `speed` (it gets there at its own acceleration), with the gait that fits how fast it is going now. */
  private locomote(a: Animal, speed: number) {
    a.speed = speed;
    const W = SPEED[a.kind].walk;
    const name = a.vel > W * 1.8 || (speed > W * 1.8 && a.vel > W) ? 'run' : a.vel > 0.15 || speed > 0.05 ? 'walk' : 'idle';
    this.play(a, name, 0.25);
    if (name !== 'idle') this.syncGait(a, name);
  }

  private setAct(a: Animal, act: Act) {
    a.pose?.set(act);
  }

  /** Turn toward a point at up to `rate` rad/s. */
  private face(a: Animal, to: THREE.Vector3, rate: number, dt: number) {
    let dy = Math.atan2(to.x - a.pos.x, to.z - a.pos.z) - a.yaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    a.yaw += Math.max(-dt * rate, Math.min(dt * rate, dy));
  }

  /** Stand over the player on the ground, `r` metres from them, facing them. */
  private standOver(a: Animal, r: number, dt: number) {
    const p = this.g.player.position;
    const dx = a.pos.x - p.x;
    const dz = a.pos.z - p.z;
    const dd = Math.hypot(dx, dz) || 1;
    const k = 1 - Math.exp(-5 * dt);
    a.pos.x += (p.x + (dx / dd) * r - a.pos.x) * k;
    a.pos.z += (p.z + (dz / dd) * r - a.pos.z) * k;
    a.speed = 0;
    a.vel = 0;
    a.target = null;
    this.face(a, p, 3, dt);
  }

  /** Keys that mean the player is moving: struggling while pinned, getting up while down. */
  private tryingToMove(): boolean {
    const i = this.g.input;
    return ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space'].some((k) => i.down(k));
  }

  /** Curled up / playing dead: lying down with C held and not moving. */
  private stillOnGround(): boolean {
    return this.g.player.crouching && !this.tryingToMove() && (this.m.hunt?.aim ?? 0) < 0.3;
  }

  /** Knocked into the snow by `a`: the view drops to the ground, facing it. */
  private knockDown(a: Animal) {
    const pl = this.g.player;
    this.downed = a;
    pl.yaw = Math.atan2(-(a.pos.x - pl.position.x), -(a.pos.z - pl.position.z));
    pl.pitch = 0.3;
    pl.shake(1);
    this.g.flashDamage();
  }

  /** The player gets up. Too soon, with the animal still close, and it comes back. */
  private getUp() {
    const a = this.downed;
    this.downed = null;
    if (!a || a.dead || a.dying > 0) return;
    const p = this.g.player.position;
    const d = Math.hypot(a.pos.x - p.x, a.pos.z - p.z);
    if (a.kind === 'grizzly' && a.mode === 'leave' && d < 30) {
      // ADF&G: if you move and the bear sees or hears you, it may return and renew its attack.
      this.startCharge(a);
      this.g.hud.notify('You moved too soon. The bear heard you and is coming back.', 'alert', 5000);
    } else if (a.kind === 'moose' && a.mode === 'leave' && d < 14) {
      // ADF&G: don't get up until the moose is a safe distance away, or it may renew its attack.
      this.mooseCharge(a, false);
      this.g.hud.notify('You got up too soon. The moose has turned and is coming at you again.', 'alert', 5000);
    }
  }

  private place(a: Animal) {
    a.pos.y = this.g.world.hf.height(a.pos.x, a.pos.z);
    a.obj.position.copy(a.pos);
    a.obj.rotation.order = 'YXZ';
    a.obj.rotation.y = a.yaw + Math.PI; // the models face −Z; yaw 0 moves toward +Z
    if (a.fall > 0) this.placeDown(a);
  }

  /**
   * A shot animal going down (see downCurve): the shoulders drop as the front
   * legs fold, then the hips, so it pitches forward onto its chest and levels
   * out lying on it; then it rolls onto its side. The body turns about its own
   * middle, which stays over the same spot, at the height that puts the belly
   * (then the flank) on the snow, and tilts to the lie of the ground under it.
   */
  private placeDown(a: Animal) {
    const sh = SHAPE[a.kind] ?? HARE_SHAPE;
    // A hare is light and goes straight down.
    const t = a.fall * DOWN_TIME * (a.kind === 'hare' ? 3 : 1);
    const { front, hind, side } = downCurve(t);
    const c1 = sh.c[1];
    const [w, h, l] = sh.half;
    const chest = h * 1.08; // middle of the body lying on its chest, legs folded under
    const drop = c1 - chest;
    const dF = drop * (0.6 * front + 0.4 * hind);
    const dH = drop * hind;
    const pitch = -Math.atan2(dF - dH, l * 1.6);
    const roll = side * 1.36 * a.rollSide;
    // Height of the middle above the snow: an ellipse (half-width w, half-height `chest`) rolled by `roll`.
    const lift = c1 - (dF + dH) / 2 + Math.hypot(chest * Math.cos(roll), w * 1.04 * Math.sin(roll)) - chest;
    // The ground under it: its middle, and either end and either side for the tilt.
    const hf = this.g.world.hf;
    const fx = Math.sin(a.yaw);
    const fz = Math.cos(a.yaw);
    const cx = a.pos.x + fx * sh.c[2];
    const cz = a.pos.z + fz * sh.c[2];
    const sw = Math.max(w, c1 * 0.45);
    const hC = hf.height(cx, cz);
    const hFr = hf.height(cx + fx * l, cz + fz * l);
    const hBk = hf.height(cx - fx * l, cz - fz * l);
    // The animal's right is (-fz, fx) (the models face -Z, x to their right).
    const hR = hf.height(cx - fz * sw, cz + fx * sw);
    const hL = hf.height(cx + fz * sw, cz - fx * sw);
    const lying = Math.max(hind, side);
    const tiltX = lying * Math.atan2(hFr - hBk, 2 * l);
    const tiltZ = lying * Math.atan2(hR - hL, 2 * sw);
    const ground = Math.max(hC, (hFr + hBk) / 2, (hR + hL) / 2);
    const q = a.obj.quaternion.setFromEuler(new THREE.Euler(pitch + tiltX, a.yaw + Math.PI, roll + tiltZ, 'YXZ'));
    // Place the object so that its body middle (model frame: the models face -Z) lands there.
    const mid = new THREE.Vector3(-sh.c[0], c1, -sh.c[2]).applyQuaternion(q);
    a.obj.position.set(cx - mid.x, ground + lift - mid.y, cz - mid.z);
  }

  /* ----------------------------------------------------------------- Update */
  update(dt: number) {
    const g = this.g;
    const p = g.player.position;
    for (const h of this.herds) if (h.t > 0) h.t -= dt;
    for (const a of this.animals) {
      const dx = a.pos.x - p.x;
      const dz = a.pos.z - p.z;
      const d = Math.hypot(dx, dz);
      if (a.dead) {
        if (a.fall < 1) this.goDown(a, d, dt);
        a.obj.visible = d < 260 && !a.covered;
        continue;
      }
      // Wounded: bleeding, and a trail of blood in the snow.
      if (a.bleed > 0) {
        a.hp -= a.bleed * dt;
        this.dropBlood(a, false);
        if (a.hp <= 0 && a.dying <= 0) a.dying = 0.01;
      }
      if (a.dying > 0) {
        a.dying -= dt;
        if (a.dying <= 0) {
          this.kill(a);
          continue;
        }
        if (a.kind === 'grizzly' && (a.mode === 'charge' || a.mode === 'maul')) this.grizzly_(a, d, dt);
        else if (a.dying < 0.8) {
          // The last strides: it slows, head going down, unsteady.
          this.runOff(a, 0.4);
          this.setAct(a, 'stagger');
        } else this.runOff(a, 0.85);
      } else if (a.kind === 'moose') this.moose_(a, d, dt);
      else if (a.kind === 'caribou') this.caribou(a, d, dt);
      else if (a.kind === 'grizzly') this.grizzly_(a, d, dt);
      else this.hare(a, d, dt);
      // Speed up or brake toward the speed it wants; move toward the target or along its heading.
      const acc = a.speed > a.vel ? ACCEL[a.kind] : DECEL[a.kind];
      a.vel += Math.max(-acc * dt, Math.min(acc * dt, a.speed - a.vel));
      if (a.vel > 0.01) {
        let hx = Math.sin(a.yaw);
        let hz = Math.cos(a.yaw);
        if (a.target) {
          const tx = a.target.x - a.pos.x;
          const tz = a.target.z - a.pos.z;
          const want = Math.atan2(tx, tz);
          let dy = want - a.yaw;
          while (dy > Math.PI) dy -= Math.PI * 2;
          while (dy < -Math.PI) dy += Math.PI * 2;
          a.yaw += Math.max(-dt * 2.5, Math.min(dt * 2.5, dy));
          hx = Math.sin(a.yaw);
          hz = Math.cos(a.yaw);
          if (Math.hypot(tx, tz) < 0.8) a.target = null;
        }
        let nx = a.pos.x + hx * a.vel * dt;
        let nz = a.pos.z + hz * a.vel * dt;
        // A charging bear at close range comes around any trunk in its way.
        const closing = a.kind === 'grizzly' && (a.mode === 'charge' || a.mode === 'bluff') && d < 6;
        if (a.kind !== 'hare' && !closing) {
          const r = g.world.collision.resolve(nx, nz, RADIUS[a.kind], a.pos.y + 0.3, a.pos.y + 1.8);
          nx = r.x;
          nz = r.z;
        }
        // Animals keep inside the valley, except a bear chasing you.
        if (!(a.kind === 'grizzly' && a.mode === 'charge')) {
          nx = Math.max(-192, Math.min(192, nx));
          nz = Math.max(-192, Math.min(192, nz));
        }
        // Keep out of the open river channel.
        if (Math.abs(riverSignedDistance(nx, nz)) > 3 || a.kind === 'hare') {
          a.pos.x = nx;
          a.pos.z = nz;
        } else {
          a.target = a.home.clone();
        }
      }
      this.place(a);
      // Animation only near the camera (and through the scope, farther).
      const animate = !!a.mixer && (d < 160 || (this.m.hunt?.scoped && d < 320));
      if (animate) {
        a.pose?.reset();
        a.mixer!.update(dt);
      }
      a.pose?.update(dt, animate);
      a.obj.visible = d < 260;
    }
    // Lying in the snow: get up once nothing is on top of you (see getUp for getting up too soon).
    const down = this.downed;
    if (down) {
      const attacking = down.mode === 'maul' && !down.dead && down.dying <= 0;
      if (!attacking && this.tryingToMove()) this.getUp();
      else if (!attacking && down.mode === 'leave') {
        const d = Math.hypot(down.pos.x - p.x, down.pos.z - p.z);
        const S = down.kind === 'moose' ? this.moose : this.bear;
        if (!S.safeTold && d > (down.kind === 'moose' ? 16 : 32)) {
          S.safeTold = true;
          g.hud.notify(down.kind === 'moose' ? 'The moose is well away now. Get up slowly (W) and keep clear of it.' : 'The bear has gone. Get up slowly (W), move away from here, and do not go back.', 'info', 6000);
        }
      }
    }
    // On the ground you cannot walk; getting up comes first.
    this.pinned = !!this.downed;
  }

  /** The player is down in the snow (no walking away). */
  pinned = false;

  /** Run away from the player (wounded or fleeing a shot), at `k` of full speed. */
  private runOff(a: Animal, k: number) {
    const p = this.g.player.position;
    if (!a.target || Math.hypot(a.target.x - a.pos.x, a.target.z - a.pos.z) < 3) {
      const away = new THREE.Vector3(a.pos.x - p.x, 0, a.pos.z - p.z).normalize();
      const turn = this.rng.range(-0.5, 0.5);
      const dir = away.applyAxisAngle(new THREE.Vector3(0, 1, 0), turn);
      a.target = new THREE.Vector3(THREE.MathUtils.clamp(a.pos.x + dir.x * 40, -185, 185), 0, THREE.MathUtils.clamp(a.pos.z + dir.z * 40, -185, 185));
    }
    this.locomote(a, SPEED[a.kind].run * k);
  }

  /* ------------------------------------------------------------- Shooting */
  /** The animal's hit shapes in world space (Hunting traces the shot against them). */
  hitShape(a: Animal) {
    const sh = SHAPE[a.kind];
    if (!sh) return null;
    const f = new THREE.Vector3(Math.sin(a.yaw), 0, Math.cos(a.yaw));
    const up = new THREE.Vector3(0, 1, 0);
    const r = new THREE.Vector3().crossVectors(up, f);
    const at = (v: [number, number, number]) => a.pos.clone().addScaledVector(r, v[0]).addScaledVector(up, v[1]).addScaledVector(f, v[2]);
    return { center: at(sh.c), axes: [r, up, f] as [THREE.Vector3, THREE.Vector3, THREE.Vector3], half: new THREE.Vector3(...sh.half), vital: at(sh.vital), vitalR: sh.r };
  }

  /** A bullet strikes `a`. */
  hit(a: Animal, zone: 'vital' | 'body', dist: number) {
    const g = this.g;
    const dmg = zone === 'vital' ? (a.kind === 'grizzly' ? GRIZZLY_VITAL : DAMAGE.vital) : DAMAGE.body;
    a.hp -= dmg;
    a.bleed = Math.max(a.bleed, zone === 'vital' ? 2 : a.kind === 'grizzly' ? 0.22 : 0.3);
    this.dropBlood(a, true);
    if (!this.hunted) {
      this.hunted = true;
      g.decisions.record('hunt-shot', zone === 'vital' ? 'clean' : 'wounded', { animal: a.kind, distance: Math.round(dist) });
    }
    if (a.kind === 'grizzly') {
      this.bear.hit++;
      if (!this.bear.recorded) this.recordBear('shot');
      if (a.hp <= 0) a.dying = a.mode === 'charge' || a.mode === 'maul' ? 1.6 : 0.6;
      else if (a.mode !== 'maul') this.startCharge(a);
      g.audio.bear(true, this.pan(a), 1);
      g.hud.notify(zone === 'vital' ? (a.hp > 0 ? 'Hit hard behind the shoulder, but it is still coming!' : 'A hit behind the shoulder. The bear stumbles.') : 'Hit, but not in the vitals. The bear roars and comes for you!', 'alert', 4000);
      return;
    }
    if (a.hp <= 0) {
      // Even a heart-lung hit usually runs a short way before it falls.
      a.dying = this.rng.range(2.5, 5);
      a.mode = 'flee';
      a.target = null;
      g.hud.notify('A good hit, just behind the front shoulder. It bolts, then slows.', 'info', 4500);
    } else {
      a.mode = 'flee';
      a.target = null;
      a.timer = 14;
      g.hud.notify('Hit, but too far from the heart and lungs. It runs off wounded: follow the blood trail.', 'alert', 6000);
      if (!this.woundTold) {
        this.woundTold = true;
        this.m.thought('A wounded animal suffers. Aim just behind the front shoulder, and only take a shot I am sure of.', 6000);
      }
      // A wounded moose close by turns on you.
      if (a.kind === 'moose' && dist < 30) this.mooseCharge(a, false);
    }
  }
  private hunted = false;
  private woundTold = false;

  /** A shot was fired from `from`: animals in earshot react. */
  onShot(from: THREE.Vector3, hitAnimal: Animal | null) {
    for (const a of this.animals) {
      if (a.dead || a === hitAnimal) continue;
      const d = Math.hypot(a.pos.x - from.x, a.pos.z - from.z);
      if (a.kind === 'hare') {
        if (d < 60 && a.mode !== 'flee') this.hare(a, 0, 0);
        continue;
      }
      if (a.kind === 'caribou') {
        const h = this.herds[a.herd ?? 0];
        if (d < 450 && h.t <= 0) {
          const away = new THREE.Vector3(a.pos.x - from.x, 0, a.pos.z - from.z).normalize();
          h.fleeTo = new THREE.Vector3(THREE.MathUtils.clamp(a.pos.x + away.x * 120, -180, 180), 0, THREE.MathUtils.clamp(a.pos.z + away.z * 120, -180, 180));
          h.t = 14;
          for (const b of this.animals) if (b.herd === a.herd && b.kind === 'caribou') b.mode = 'graze';
        }
        continue;
      }
      if (a.kind === 'moose' && d < 300 && a.mode !== 'charge' && a.mode !== 'maul') {
        a.mode = 'flee';
        a.target = null;
        a.timer = 10;
        continue;
      }
      if (a.kind === 'grizzly' && d < 220 && (a.mode === 'graze' || a.mode === 'walk' || a.mode === 'idle')) {
        a.mode = 'alert';
        a.timer = 0;
        this.bear.lastDist = Math.hypot(a.pos.x - this.g.player.position.x, a.pos.z - this.g.player.position.z);
      }
    }
  }

  private kill(a: Animal) {
    a.dead = true;
    a.dying = 0;
    a.bleed = 0;
    a.speed = 0;
    a.target = null;
    a.fall = 0.001;
    // It goes over toward the downhill side (on the flat, either way).
    const n = this.g.world.hf.normal(a.pos.x, a.pos.z);
    const downRight = -n.x * Math.cos(a.yaw) + n.z * Math.sin(a.yaw);
    a.rollSide = Math.abs(downRight) > 0.03 ? (downRight > 0 ? -1 : 1) : (Math.floor(a.pos.x * 3.7 + a.pos.z * 1.3) & 1 ? 1 : -1);
    // Its legs give way: the stride runs down into a stand and the legs fold (AnimalPose 'die').
    this.play(a, 'idle', 0.6);
    this.setAct(a, 'die');
    if (a.kind === 'grizzly' && !this.bear.recorded) this.recordBear('shot');
  }

  /**
   * Going down (DOWN_TIME): carried a stride or two on by its speed as the legs
   * fold, then onto its chest and over onto its side. Once it lies still it is
   * a carcass that can be butchered, and the skeleton is no longer posed.
   */
  private goDown(a: Animal, d: number, dt: number) {
    a.fall = Math.min(1, a.fall + dt / DOWN_TIME);
    if (a.vel > 0) {
      a.vel = Math.max(0, a.vel - DECEL[a.kind] * 1.3 * dt);
      // A bear shot in a charge does not slide on into the person it was charging.
      if (d < 2) a.vel = 0;
      let nx = a.pos.x + Math.sin(a.yaw) * a.vel * dt;
      let nz = a.pos.z + Math.cos(a.yaw) * a.vel * dt;
      if (a.kind !== 'hare') {
        const r = this.g.world.collision.resolve(nx, nz, RADIUS[a.kind], a.pos.y + 0.3, a.pos.y + 1.8);
        nx = r.x;
        nz = r.z;
      }
      if (Math.abs(riverSignedDistance(nx, nz)) > 3 || a.kind === 'hare') {
        a.pos.x = nx;
        a.pos.z = nz;
      } else a.vel = 0;
    }
    this.place(a);
    if (a.mixer) {
      a.pose?.reset();
      a.mixer.update(dt);
    }
    a.pose?.update(dt, true);
    if (a.fall >= 1) this.m.hunt.addCarcass(a, this.carcassCenter(a));
  }

  /**
   * After the last meat is cut: what is left is covered over with snow, a low
   * drift where it lay (and nothing more to do there).
   */
  coverCarcass(a: Animal) {
    if (a.covered) return;
    a.covered = true;
    a.obj.visible = false;
    const sh = SHAPE[a.kind] ?? HARE_SHAPE;
    const center = this.carcassCenter(a);
    const [, c1] = sh.c;
    const [w, , l] = sh.half;
    // Lying on its side, the legs reach out from its belly: the drift is longer than the body and as wide as the legs reach.
    const geo = new THREE.SphereGeometry(1, 28, 12, 0, Math.PI * 2, 0, Math.PI / 2);
    const pos = geo.attributes.position;
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      // Lumpy, wind-packed, with a flat foot spreading into the snow around it.
      const n = 1 + 0.07 * Math.sin(v.x * 5.1 + v.z * 2.3) + 0.05 * Math.sin(v.z * 7.7 - v.x * 3.1);
      const foot = 1 + 0.25 * (1 - v.y) ** 4;
      pos.setXYZ(i, v.x * n * foot, v.y * n, v.z * n * foot);
    }
    geo.computeVertexNormals();
    const mound = new THREE.Mesh(geo, this.moundMat());
    mound.scale.set(Math.max(w * 1.8, c1 * 0.6), w * 1.5, l * 1.3);
    // Centred a little toward where its legs lay (to its right if it went over onto its left side).
    const fx = Math.sin(a.yaw);
    const fz = Math.cos(a.yaw);
    const off = a.rollSide * c1 * 0.18;
    const mx = center.x - fz * off;
    const mz = center.z + fx * off;
    const ground = (x: number, z: number) => this.g.world.groundHeight(x, z);
    mound.position.set(mx, ground(mx, mz), mz);
    mound.rotation.y = a.yaw;
    mound.castShadow = true;
    mound.receiveShadow = true;
    this.group.add(mound);
    settle(mound, ground, 'sink');
    mound.position.y -= 0.04;
  }

  private moundMatCache: THREE.MeshStandardMaterial | null = null;
  private moundMat() {
    return (this.moundMatCache ??= addSnow(new THREE.MeshStandardMaterial({ color: 0xcfd6e0, roughness: 0.9 }), { amount: 1, from: -0.4, to: 0.3 }));
  }

  /** Middle of the fallen body (for butchering). */
  private carcassCenter(a: Animal): THREE.Vector3 {
    a.obj.updateMatrixWorld(true);
    const sh = SHAPE[a.kind];
    if (!sh) return a.pos.clone();
    return new THREE.Vector3(sh.c[0], sh.c[1], sh.c[2]).applyMatrix4(new THREE.Matrix4().makeRotationY(Math.PI)).applyMatrix4(a.obj.matrixWorld);
  }

  /** Blood on the snow under a wounded animal: drops along its track, a splash where it was hit. */
  private dropBlood(a: Animal, splash: boolean) {
    const gap = a.bleed > 1 ? 1.0 : 2.4;
    if (!splash && Math.hypot(a.pos.x - a.lastDrop.x, a.pos.z - a.lastDrop.z) < gap) return;
    a.lastDrop.copy(a.pos);
    const n = splash ? 9 : this.rng.int(1, 3);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    for (let i = 0; i < n; i++) {
      const x = a.pos.x + this.rng.range(-0.4, 0.4) * (splash ? 2 : 1);
      const z = a.pos.z + this.rng.range(-0.4, 0.4) * (splash ? 2 : 1);
      const y = this.g.world.groundHeight(x, z) + 0.012;
      const sc = this.rng.range(0.4, splash ? 1.6 : 1.1);
      q.setFromUnitVectors(new THREE.Vector3(0, 1, 0), this.g.world.hf.normal(x, z));
      m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(sc, 1, sc * this.rng.range(0.6, 1.3)));
      this.blood.setMatrixAt(this.bloodN % 600, m);
      this.bloodN++;
    }
    this.blood.count = Math.min(600, this.bloodN);
    this.blood.instanceMatrix.needsUpdate = true;
  }

  private pan(a: Animal): number {
    const g = this.g;
    const to = new THREE.Vector3(a.pos.x - g.camera.position.x, 0, a.pos.z - g.camera.position.z).normalize();
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(g.camera.quaternion);
    return THREE.MathUtils.clamp(to.dot(right), -1, 1);
  }

  /* --------------------------------------------------------------- Grizzly */
  /**
   * The grizzly. ADF&G and NPS: don't run (you can't outrun a bear, and like a
   * dog it chases what flees); face it, talk calmly and back away slowly, and if
   * it follows, stop and hold your ground; a bluff charge may come within a few
   * feet before it turns away; if a brown bear makes contact, play dead (flat on
   * your stomach, hands over the back of your neck) and stay still until it
   * leaves, because moving may bring it back; in a prolonged attack, fight back.
   * In the game: C held, not moving, is lying still; E or left click is fighting back.
   */
  private grizzly_(a: Animal, d: number, dt: number) {
    const g = this.g;
    const p = g.player.position;
    const B = this.bear;
    B.huff -= dt;
    switch (a.mode) {
      case 'bluff': {
        a.chargeT += dt;
        if (B.stage === 0) {
          // The rush. Running now turns it into the real thing.
          if (g.player.sprinting) {
            if (!B.recorded) this.recordBear('ran');
            this.startCharge(a);
            g.hud.notify('You ran, and it is coming for you. You cannot outrun a bear.', 'alert', 5000);
            return;
          }
          if (!g.player.moving) B.held += dt;
          a.target = p.clone();
          this.setAct(a, 'threat');
          // Brakes in time to stop a few feet short.
          if (d < B.stopAt + (a.vel * a.vel) / (2 * DECEL.grizzly)) {
            B.stage = 1;
            a.timer = 0;
            a.target = null;
            g.audio.bear(false, this.pan(a), 1);
          } else this.locomote(a, SPEED.grizzly.run * 0.92);
          return;
        }
        if (B.stage === 1) {
          // Stopped short: braced, head low, huffing.
          a.timer += dt;
          this.locomote(a, 0);
          this.setAct(a, a.vel > 0.5 || a.timer < 0.9 ? 'brace' : 'threat');
          this.face(a, p, 1.5, dt);
          if (a.timer > 1.3) {
            // Then it turns away.
            B.stage = 2;
            a.timer = 0;
            const away = Math.atan2(a.pos.x - p.x, a.pos.z - p.z) + (this.rng.next() < 0.5 ? 0.7 : -0.7);
            a.target = new THREE.Vector3(a.pos.x + Math.sin(away) * 20, 0, a.pos.z + Math.cos(away) * 20);
            g.hud.notify(B.held > 1.5 ? 'It stopped a few feet short and turned away: a bluff charge. You held your ground. Now back away slowly, talking to it.' : 'It stopped a few feet short and turned away: a bluff charge. Stand your ground, talk calmly, back away slowly. Do not run.', 'alert', 7000);
          }
          return;
        }
        // Lopes off a way, then turns to watch.
        a.timer += dt;
        this.setAct(a, '');
        this.locomote(a, 4.2);
        if (a.timer > 3.6 || !a.target) {
          a.mode = 'alert';
          a.timer = 0;
          a.target = null;
          this.locomote(a, 0);
          B.bluffed = true;
          B.calm = B.held > 1.5 ? 2 : 0;
          B.lastDist = d;
        }
        return;
      }
      case 'charge': {
        a.chargeT += dt;
        a.target = p.clone();
        this.setAct(a, 'threat');
        this.locomote(a, SPEED.grizzly.run);
        if (d < 1.7) {
          // Contact: it bowls you over.
          a.mode = 'maul';
          a.timer = 0;
          a.vel = Math.min(a.vel, 1.5);
          B.still = 0;
          B.fight = 0;
          B.prolongTold = false;
          B.safeTold = false;
          B.mauls++;
          g.survival.damage(15, 'a grizzly attack (simulated)');
          this.knockDown(a);
          g.audio.bear(true, 0, 1);
          g.hud.notify(B.mauls > 1 ? 'It is on you again. Play dead: hold C and do not move.' : 'The bear knocked you down. Play dead: hold C, lie flat and keep still, hands over the back of your neck.', 'alert', 7000);
          return;
        }
        if (a.chargeT > 14 && d > 45) this.bearLeaves(a, 90);
        return;
      }
      case 'maul': {
        a.timer += dt;
        this.standOver(a, 1.35, dt);
        const still = this.stillOnGround();
        if (still) B.still += dt;
        else B.still = Math.max(0, B.still - dt * 2);
        // Fighting back: right when the attack goes on; early, it is struggling and keeps it attacking.
        if (g.input.consume('MouseLeft') || g.input.consume('KeyE')) {
          g.player.shake(0.5);
          if (a.timer > 6) {
            B.fight++;
            g.audio.bear(true, 0, 0.9);
          } else B.still = 0;
        }
        const biting = !still || B.still < 1.2;
        this.setAct(a, biting ? 'bite' : 'sniff');
        const ph = a.pose?.t ?? a.timer;
        const crossed = Math.floor((ph - BITE_HIT * BITE_PERIOD) / BITE_PERIOD) !== Math.floor((ph - dt - BITE_HIT * BITE_PERIOD) / BITE_PERIOD);
        if (biting && crossed && ph > BITE_PERIOD * BITE_HIT) {
          g.survival.damage(still ? 3 : 6, 'a grizzly attack (simulated)');
          g.flashDamage();
          g.player.shake(0.6);
          if (Math.random() < 0.5) g.audio.bear(!still, 0, 0.8);
        }
        if (!B.prolongTold && a.timer > 6 && B.still < 1) {
          B.prolongTold = true;
          g.hud.notify('The attack is not stopping. Fight back: hit it in the face (E or left click), as hard as you can.', 'alert', 6000);
        }
        if (B.still > 4.5) {
          if (!B.recorded) this.recordBear('played-dead');
          this.bearLeaves(a, 120);
          g.hud.notify('The bear sniffs at you, huffs and moves off. Stay down and keep still until it has gone.', 'alert', 7000);
        } else if (B.fight >= 5) {
          if (!B.recorded) this.recordBear('fought-back');
          this.bearLeaves(a, 120);
          g.hud.notify('It flinches from the blows and backs off. Stay down until it has gone.', 'alert', 6000);
        } else if (a.timer > 16) {
          if (!B.recorded) this.recordBear('fought');
          this.bearLeaves(a, 120);
          g.hud.notify('The bear breaks off and moves away.', 'alert', 6000);
        }
        return;
      }
      case 'leave': {
        a.timer -= dt;
        if (!a.target) a.target = a.home.clone();
        this.setAct(a, '');
        this.locomote(a, SPEED.grizzly.walk * 1.4);
        if (a.timer <= 0 && d > 70) {
          a.mode = 'graze';
          a.timer = this.rng.range(5, 12);
        }
        // Still close and the player comes at it again.
        if (a.timer < 60 && d < 10 && !this.downed) this.startCharge(a);
        return;
      }
      case 'alert': {
        this.setAct(a, d < 35 ? 'threat' : '');
        if (B.huff <= 0) {
          B.huff = this.rng.range(3, 6);
          g.audio.bear(false, this.pan(a), THREE.MathUtils.clamp(40 / Math.max(10, d), 0.2, 1));
        }
        if (g.player.sprinting && d < 90) {
          if (!B.recorded) this.recordBear('ran');
          this.startCharge(a);
          g.hud.notify('You ran, and it is chasing you. You cannot outrun a bear.', 'alert', 5000);
          return;
        }
        const closing = d < B.lastDist - 0.3 * dt && B.follow <= 0;
        if (B.follow > 0) {
          // Following you. ADF&G and NPS: if the bear follows, stop and hold your ground.
          B.follow -= dt;
          a.target = p.clone();
          this.locomote(a, 1.3);
          if (!g.player.moving) {
            B.heldT += dt;
            B.calm += dt * 1.5;
            if (B.heldT > 1.6) B.follow = 0;
          }
          if (d < 13) B.follow = 0;
          if (B.follow <= 0) a.target = null;
        } else {
          a.target = null;
          this.locomote(a, 0);
          this.face(a, p, 1.2, dt);
        }
        if (d < 18 && !B.bluffed) {
          this.startBluff(a);
          return;
        }
        if (d < 11 && closing) {
          this.startCharge(a);
          return;
        }
        // Backing away slowly while it watches calms it (less while it is following).
        if (d > B.lastDist + 0.02 * dt * 60 && !g.player.sprinting) B.calm += dt * (B.follow > 0 ? 0.3 : 1);
        else if (closing) B.calm = Math.max(0, B.calm - dt * 0.5);
        B.lastDist = d;
        a.timer += dt;
        // Sometimes it follows a few steps.
        if (B.follow <= 0 && B.follows < 2 && d > 15 && d < 45 && a.timer > 3 && B.calm > 1 && B.calm < 5 && this.rng.next() < dt * 0.15) {
          B.follow = this.rng.range(3, 5);
          B.follows++;
          B.heldT = 0;
          if (!B.followTold) {
            B.followTold = true;
            g.hud.notify('It is following you. Stop, and hold your ground.', 'alert', 5000);
          }
        }
        if (d > 70 || B.calm > 6 || (a.timer > 30 && d > 30)) {
          if (!B.recorded && B.calm > 3) this.recordBear('backed-away');
          this.bearLeaves(a, 30);
        }
        return;
      }
      default: {
        // Roaming near its den, digging at the snow.
        this.setAct(a, '');
        this.browse(a, dt, 70);
        if (a.mode === 'walk') a.speed = SPEED.grizzly.walk;
        const noticed = d < (g.player.sprinting ? 80 : g.player.crouching ? 30 : 55);
        if (noticed) {
          a.mode = 'alert';
          a.timer = 0;
          B.calm = 0;
          B.lastDist = d;
          B.huff = 0.5;
          if (!B.told) {
            B.told = true;
            this.m.thought('A grizzly, up in the middle of winter. Do not run. Face it, talk to it calmly, and back away slowly.', 7000);
          }
        }
      }
    }
  }

  private startBluff(a: Animal) {
    const B = this.bear;
    a.mode = 'bluff';
    a.chargeT = 0;
    B.stage = 0;
    B.held = 0;
    // ADF&G: a charging bear might come within a few feet before running off.
    B.stopAt = this.rng.range(2.4, 4.5);
    this.g.audio.bear(true, this.pan(a), 1);
  }

  private startCharge(a: Animal) {
    a.mode = 'charge';
    a.chargeT = 0;
    this.g.audio.bear(true, this.pan(a), 1);
  }

  /** Walk off, away from the player first (its den may lie the other way), then home. */
  private bearLeaves(a: Animal, seconds: number) {
    const p = this.g.player.position;
    const away = Math.atan2(a.pos.x - p.x, a.pos.z - p.z) + this.rng.range(-0.4, 0.4);
    a.mode = 'leave';
    a.timer = seconds;
    a.target = new THREE.Vector3(THREE.MathUtils.clamp(a.pos.x + Math.sin(away) * 60, -185, 185), 0, THREE.MathUtils.clamp(a.pos.z + Math.cos(away) * 60, -185, 185));
  }

  private recordBear(choice: 'backed-away' | 'ran' | 'played-dead' | 'fought' | 'fought-back' | 'shot') {
    if (this.bear.recorded) return;
    this.bear.recorded = true;
    this.g.decisions.record('bear-encounter', choice);
  }

  /**
   * The den: a dark entrance dug into the slope, facing downhill, with the
   * soil the bear dug out heaped in front of it, part-covered by snow.
   */
  private buildDen(at: THREE.Vector3) {
    const hf = this.g.world.hf;
    const ground = (x: number, z: number) => this.g.world.groundHeight(x, z);
    const n = hf.normal(at.x, at.z);
    const D = new THREE.Vector3(n.x, 0, n.z).normalize(); // downhill
    const S = new THREE.Vector3(-D.z, 0, D.x);
    // The entrance: an oval of darkness in the slope, facing downhill and a little up.
    const mouth = new THREE.Mesh(new THREE.CircleGeometry(0.5, 24), new THREE.MeshBasicMaterial({ color: 0x030303 }));
    mouth.scale.set(1.3, 0.85, 1);
    const mp = at.clone().addScaledVector(D, -0.35);
    mouth.position.set(mp.x, ground(mp.x, mp.z) + 0.3, mp.z);
    mouth.lookAt(mouth.position.clone().add(D.clone().add(new THREE.Vector3(0, 0.45, 0))));
    this.group.add(mouth);
    // Spoil heap: earth thrown out of the den, with snow on its top; sunk to the lowest ground under it.
    const soil = addSnow(new THREE.MeshStandardMaterial({ color: 0x5a4636, roughness: 1 }), { amount: 0.55, from: 0.45, to: 0.85 });
    const heap = new THREE.Mesh(new THREE.SphereGeometry(1, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2), soil);
    heap.scale.set(1.3, 0.3, 0.75);
    const hp = at.clone().addScaledVector(D, 0.75);
    heap.position.set(hp.x, ground(hp.x, hp.z), hp.z);
    heap.rotation.y = Math.atan2(D.x, D.z);
    heap.castShadow = true;
    heap.receiveShadow = true;
    this.group.add(heap);
    settle(heap, ground, 'sink');
    const clodGeo = new THREE.DodecahedronGeometry(0.08, 0);
    for (let i = 0; i < 9; i++) {
      const c = new THREE.Mesh(clodGeo, soil);
      const p = at.clone().addScaledVector(D, this.rng.range(1.1, 2.4)).addScaledVector(S, this.rng.range(-1.4, 1.4));
      c.scale.setScalar(this.rng.range(0.6, 1.6));
      c.position.set(p.x, ground(p.x, p.z) + 0.03 * c.scale.x, p.z);
      c.rotation.set(this.rng.range(0, 3), this.rng.range(0, 3), 0);
      c.castShadow = true;
      this.group.add(c);
    }
  }

  private wanderTarget(a: Animal, r: number) {
    const ang = this.rng.range(0, Math.PI * 2);
    const rr = this.rng.range(r * 0.3, r);
    a.target = new THREE.Vector3(a.home.x + Math.cos(ang) * rr, 0, a.home.z + Math.sin(ang) * rr);
  }

  /**
   * The moose (ADF&G, "What to Do About Aggressive Moose"): when crowded it
   * stops feeding, lays its ears back and raises its hackles, and may walk
   * slowly toward you. Most charges are bluffs, but don't wait to find out: run
   * and get behind something solid such as a tree; it won't chase far, and you
   * can run round a tree faster than it can. It kicks forward with its front
   * hooves; if it knocks you down it may stomp and kick: curl up, protect your
   * head and hold still, and don't get up until it is a safe distance away.
   */
  private moose_(a: Animal, d: number, dt: number) {
    const g = this.g;
    const p = g.player.position;
    const M = this.moose;
    switch (a.mode) {
      case 'charge': {
        a.chargeT += dt;
        a.target = p.clone();
        this.setAct(a, 'threat');
        // A trunk right by you, between you and it, once it is close.
        const blocked = d < 8 && this.treeBetween(a.pos, p);
        if (M.bluff) {
          // A bluff: it pulls up short (or at the tree), stamps, and stands its ground.
          if (blocked || d < M.stopAt + (a.vel * a.vel) / (2 * DECEL.moose)) {
            a.mode = 'alert';
            a.target = null;
            this.locomote(a, 0);
            M.bluff = false;
            M.stampT = STRIKE_PERIOD * 1.1;
            M.graceT = 3;
            a.crowd = 2;
            g.hud.notify('It pulled up short and stamped: a bluff. Most moose charges are, but do not wait to find out. Get away from it.', 'alert', 6500);
          } else this.locomote(a, SPEED.moose.run * 0.9);
          return;
        }
        if (blocked) {
          // You are round the tree: it slows, trying to get at you.
          M.blockT += dt;
          this.locomote(a, 1.6);
          if (!M.coverTold) {
            M.coverTold = true;
            g.hud.notify('Keep the trunk between you. You can get round a tree faster than it can.', 'alert', 5000);
          }
        } else {
          M.blockT = Math.max(0, M.blockT - dt * 0.5);
          this.locomote(a, SPEED.moose.run);
        }
        if (d < 2.1 && !blocked) {
          // Contact: it strikes with its front hooves and you go down.
          a.mode = 'maul';
          a.timer = 0;
          a.vel = Math.min(a.vel, 1);
          M.still = 0;
          M.safeTold = false;
          g.survival.damage(20, 'a moose attack (simulated)');
          g.survival.stamina = 0;
          this.knockDown(a);
          g.hud.notify('The moose struck you down and is stomping. Curl up: hold C, protect your head and keep still.', 'alert', 7000);
          return;
        }
        // ADF&G: they won't chase you very far.
        if (M.blockT > 2.5 || (a.chargeT > 4 && d > 6) || Math.hypot(a.pos.x - M.from.x, a.pos.z - M.from.z) > 30) {
          this.recordMoose('took-cover');
          this.mooseLeaves(a);
          g.hud.notify('The moose gives up and turns away. Keep well clear of it.', 'alert', 5000);
        }
        return;
      }
      case 'maul': {
        // Over you, striking and stomping, until you are clearly no threat.
        a.timer += dt;
        this.standOver(a, 1.7, dt);
        const still = this.stillOnGround();
        if (still) M.still += dt;
        else M.still = Math.max(0, M.still - dt * 2);
        const striking = !still || M.still < 1;
        this.setAct(a, striking ? 'strike' : 'threat');
        const ph = a.pose?.t ?? a.timer;
        const crossed = Math.floor((ph - STRIKE_HIT * STRIKE_PERIOD) / STRIKE_PERIOD) !== Math.floor((ph - dt - STRIKE_HIT * STRIKE_PERIOD) / STRIKE_PERIOD);
        if (striking && crossed && ph > STRIKE_PERIOD * STRIKE_HIT) {
          g.survival.damage(still ? 3 : 9, 'a moose attack (simulated)');
          g.flashDamage();
          g.player.shake(0.8);
        }
        if (M.still > 3.2 || a.timer > 9) {
          this.recordMoose(M.still > 3.2 ? 'curled-up' : 'charged');
          this.mooseLeaves(a);
          g.hud.notify(M.still > 3.2 ? 'It stands over you, ears back, then walks off. Stay curled up until it is well away.' : 'The moose leaves you in the snow and walks off. Stay down until it is well away.', 'alert', 7000);
        }
        return;
      }
      case 'leave': {
        // Walks off and goes back to browsing well away from you.
        a.timer -= dt;
        this.setAct(a, a.timer > 20 ? 'threat' : '');
        this.locomote(a, SPEED.moose.walk * 1.1);
        if (!a.target || a.timer <= 0) {
          a.mode = 'graze';
          a.home = a.pos.clone();
          a.crowd = 0;
          a.timer = this.rng.range(6, 12);
          this.locomote(a, 0);
        }
        return;
      }
      case 'flee': {
        // Spooked by a shot: trots off, then slows and stands (a wounded one beds down where it stops).
        a.timer -= dt;
        this.setAct(a, '');
        this.runOff(a, a.bleed > 0 ? 0.8 : 0.6);
        if (a.timer <= 0) {
          a.mode = a.bleed > 0 ? 'idle' : 'graze';
          a.home = a.pos.clone();
          a.timer = this.rng.range(4, 10);
          a.target = null;
          this.locomote(a, 0);
        }
        return;
      }
    }
    // Crowded? ADF&G: too close if it stops what it is doing, lays its ears back, licks its lips or raises its hackles.
    if (d < 22 && !this.downed) {
      if (a.mode !== 'alert') {
        a.mode = 'alert';
        a.target = null;
        M.lastD = d;
        if (!this.moose.alerted) {
          this.moose.alerted = true;
          this.m.thought('A moose. It has stopped feeding and is watching me.', 4500);
        }
      }
      // Backing off calms it; staying close (or coming closer) winds it up.
      const retreating = d > M.lastD + 0.5 * dt && a.vel < 0.2;
      M.lastD = d;
      M.graceT = Math.max(0, M.graceT - dt);
      if (retreating) a.crowd = Math.max(0, a.crowd - dt * 1.2);
      else a.crowd += dt * (d < 9 ? 2.5 : d < 14 ? 1 : 0.2);
      if (M.stampT > 0) {
        M.stampT -= dt;
        this.setAct(a, 'strike');
      } else this.setAct(a, a.crowd > 1.5 ? 'threat' : '');
      if (a.crowd > 3.5 && d > 7.5 && M.stampT <= 0) {
        // ADF&G: a moose that sees you and walks slowly towards you is not trying to be your friend.
        a.target = p.clone();
        this.locomote(a, 0.8);
      } else {
        a.target = null;
        this.locomote(a, 0);
        this.face(a, p, 1.5, dt);
      }
      if (a.crowd > 2.5 && !this.told.signs) {
        this.told.signs = true;
        g.hud.notify('Its ears are back and the hair on its hump is up. It is coming toward you. Too close.', 'alert', 5000);
      }
      if (a.crowd > 6.5 || (d < 5 && !retreating && M.graceT <= 0)) this.mooseCharge(a, d > 6);
      return;
    }
    if (a.mode === 'alert') {
      this.setAct(a, '');
      this.locomote(a, 0);
      a.crowd = Math.max(0, a.crowd - dt);
      if (d > 32) {
        if (!this.moose.recorded) this.recordMoose('gave-space');
        a.mode = 'graze';
        a.timer = this.rng.range(4, 10);
      }
      return;
    }
    this.setAct(a, '');
    this.browse(a, dt, 30);
  }

  /** It charges: a bluff (ADF&G: most charges are) or the real thing. */
  private mooseCharge(a: Animal, mayBluff: boolean) {
    const M = this.moose;
    a.mode = 'charge';
    a.chargeT = 0;
    M.bluff = mayBluff && this.rng.next() < 0.7;
    M.stopAt = this.rng.range(3.5, 6);
    M.blockT = 0;
    M.from.copy(a.pos);
    this.g.hud.notify('The moose is charging. Run, and get behind a tree!', 'alert', 4000);
  }

  /** Walk off, away from the player, and go back to browsing there. */
  private mooseLeaves(a: Animal) {
    const p = this.g.player.position;
    const away = Math.atan2(a.pos.x - p.x, a.pos.z - p.z) + this.rng.range(-0.5, 0.5);
    a.mode = 'leave';
    a.timer = 30;
    a.target = new THREE.Vector3(THREE.MathUtils.clamp(a.pos.x + Math.sin(away) * 35, -185, 185), 0, THREE.MathUtils.clamp(a.pos.z + Math.cos(away) * 35, -185, 185));
  }
  /** A trunk close to the player, between them and the moose. */
  private treeBetween(from: THREE.Vector3, to: THREE.Vector3): boolean {
    const dx = to.x - from.x;
    const dz = to.z - from.z;
    const len = Math.hypot(dx, dz) || 1;
    for (const t of this.bush?.treesNear(to.x, to.z, 2.5) ?? []) {
      const along = ((t.x - from.x) * dx + (t.z - from.z) * dz) / len;
      if (along <= 0 || along >= len) continue;
      const perp = Math.abs((t.x - from.x) * dz - (t.z - from.z) * dx) / len;
      if (perp < Math.max(0.12, t.radius) + 0.45) return true;
    }
    return false;
  }

  private recordMoose(choice: 'gave-space' | 'took-cover' | 'curled-up' | 'charged') {
    if (this.moose.recorded) return;
    this.moose.recorded = true;
    this.g.decisions.record('moose-encounter', choice);
  }

  /** Graze for a while, then walk a short way to fresh browse. */
  private browse(a: Animal, dt: number, range: number) {
    a.timer -= dt;
    if (a.mode === 'walk') {
      a.speed = SPEED[a.kind].walk;
      this.play(a, 'walk');
      this.syncGait(a, 'walk');
      if (!a.target || a.timer < -20) {
        a.mode = this.rng.next() < 0.7 ? 'graze' : 'idle';
        a.timer = this.rng.range(6, 16);
        a.speed = 0;
      }
      return;
    }
    a.speed = 0;
    this.play(a, a.mode === 'graze' ? 'graze' : 'idle');
    if (a.timer <= 0) {
      a.mode = 'walk';
      a.timer = 0;
      this.wanderTarget(a, range);
    }
  }

  /** Caribou: graze as a band; the whole band runs off when you come close. */
  private caribou(a: Animal, d: number, dt: number) {
    const h = this.herds[a.herd ?? 0];
    const p = this.g.player.position;
    if (d < 45 && h.t <= 0) {
      const away = new THREE.Vector3(a.pos.x - p.x, 0, a.pos.z - p.z).normalize();
      h.fleeTo = new THREE.Vector3(a.pos.x + away.x * 90, 0, a.pos.z + away.z * 90);
      h.fleeTo.x = Math.max(-180, Math.min(180, h.fleeTo.x));
      h.fleeTo.z = Math.max(-180, Math.min(180, h.fleeTo.z));
      h.t = 9;
      if (!this.told.caribou) {
        this.told.caribou = true;
        this.m.thought('Caribou. Even the cows carry antlers. They are off before I get close.', 5000);
      }
    }
    if (h.t > 0 && h.fleeTo) {
      if (a.mode !== 'flee') {
        a.mode = 'flee';
        a.target = new THREE.Vector3(h.fleeTo.x + this.rng.range(-10, 10), 0, h.fleeTo.z + this.rng.range(-10, 10));
      }
      a.speed = SPEED.caribou.run * (h.t < 2 ? 0.5 : 1);
      this.play(a, h.t < 2 ? 'walk' : 'run', 0.25);
      this.syncGait(a, h.t < 2 ? 'walk' : 'run');
      return;
    }
    if (a.mode === 'flee') {
      a.mode = 'graze';
      a.home = a.pos.clone();
      a.timer = this.rng.range(3, 8);
      a.target = null;
    }
    this.browse(a, dt, 14);
  }

  /** Hares sit tight on their run, then bound away along it when you get close. */
  private hare(a: Animal, d: number, dt: number) {
    const run = a.run!;
    if (a.mode === 'flee') {
      const i = a.runIdx!;
      const dir = a.timer > 0 ? 1 : -1;
      const next = run[Math.max(0, Math.min(run.length - 1, i + dir))];
      a.target = next;
      a.speed = SPEED.hare.run;
      this.play(a, 'hop', 0.1);
      this.syncGait(a, 'hop');
      if (Math.hypot(next.x - a.pos.x, next.z - a.pos.z) < 0.6) {
        a.runIdx = i + dir;
        if (a.runIdx <= 0 || a.runIdx >= run.length - 1 || d > 22) {
          a.mode = 'idle';
          a.speed = 0;
          a.target = null;
          this.play(a, 'idle', 0.15);
        }
      }
      return;
    }
    a.speed = 0;
    if (d < 7) {
      a.mode = 'flee';
      // Bound away from the player along the run.
      const i = a.runIdx!;
      const ahead = run[Math.min(run.length - 1, i + 3)];
      const behind = run[Math.max(0, i - 3)];
      const p = this.g.player.position;
      a.timer = Math.hypot(ahead.x - p.x, ahead.z - p.z) > Math.hypot(behind.x - p.x, behind.z - p.z) ? 1 : -1;
      if (!this.told.hare) {
        this.told.hare = true;
        this.m.thought('A snowshoe hare, white as the snow. Straight down its own run.', 4500);
      }
    }
  }

  dispose() {
    this.group.removeFromParent();
    for (const a of this.animals) a.mixer?.stopAllAction();
  }
}
