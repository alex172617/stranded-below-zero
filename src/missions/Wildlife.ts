/**
 * Wildlife of the interior Alaskan winter (choices checked against ADF&G
 * profiles, see SOURCES.md): moose browsing in the river willows, a small
 * band of caribou on open ground, snowshoe hares on their runs, and one
 * grizzly. Most bears are denned up in winter, but a bear disturbed in its
 * den may leave it (USFWS), and one has: it roams the slopes near its den,
 * short-tempered. There are no deer (coastal Southeast Alaska only).
 *
 * The models are built in Blender by scripts/blender/animals.py. Behaviour is
 * deliberately simple: graze, wander, flee. The moose reacts to being crowded
 * with the warning signs ADF&G lists, and charges if you stay close. The bear
 * follows the encounter guidance of ADF&G and the NPS: it may bluff-charge;
 * running sets it chasing; backing away slowly while it watches calms it; and
 * a defensive attack ends sooner if you play dead. Animals can be shot with
 * the station rifle (Hunting.ts). Distances, timings and damage are game values.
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

type Kind = 'moose' | 'caribou' | 'hare' | 'grizzly';
type Mode = 'idle' | 'graze' | 'walk' | 'flee' | 'alert' | 'charge' | 'bluff' | 'maul' | 'chase' | 'leave';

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
  speed: number;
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
  /** Falling over (0..1). */
  fall: number;
  lastDrop: THREE.Vector3;
}

/** Walking / running speeds (m/s). Gameplay values. */
const SPEED: Record<Kind, { walk: number; run: number }> = {
  moose: { walk: 1.25, run: 7 },
  caribou: { walk: 1.2, run: 6.5 },
  hare: { walk: 0, run: 4 },
  grizzly: { walk: 1.2, run: 8.5 },
};
const RADIUS: Record<Kind, number> = { moose: 0.9, caribou: 0.6, hare: 0.15, grizzly: 0.7 };
/** Hit points, and damage from a hit in the heart and lungs or elsewhere in the body (game values). */
const HP: Record<Kind, number> = { moose: 100, caribou: 60, hare: 1, grizzly: 150 };
const DAMAGE = { vital: 100, body: 35 };
const GRIZZLY_VITAL = 80;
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
  private moose = { recorded: false, alerted: false };
  /** Shared state of each caribou band: a flee direction and timer. */
  private herds: { fleeTo: THREE.Vector3 | null; t: number }[] = [];
  private hareGltf: GLTF | null = null;
  /** Blood drops in the snow from wounded animals. */
  private blood!: THREE.InstancedMesh;
  private bloodN = 0;
  private bear = { told: false, recorded: false, bluffed: false, calm: 0, mauls: 0, still: 0, hit: 0, leaveT: 0, lastDist: 0, huff: 0 };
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
      mode: kind === 'hare' ? 'idle' : 'graze', timer: this.rng.range(2, 10), speed: 0, crowd: 0, chargeT: 0,
      hp: HP[kind], bleed: 0, dead: false, dying: 0, fall: 0, lastDrop: pos.clone(),
    };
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
    act.timeScale = gt.stride > 0 ? Math.max(0.3, Math.min(3, (a.speed * gt.duration) / gt.stride)) : 1;
  }

  private place(a: Animal) {
    a.pos.y = this.g.world.hf.height(a.pos.x, a.pos.z);
    a.obj.position.copy(a.pos);
    a.obj.rotation.order = 'YXZ';
    a.obj.rotation.y = a.yaw + Math.PI; // the models face −Z; yaw 0 moves toward +Z
    if (a.fall > 0) {
      // Fallen over onto its side, rolled about its long axis; raised by half its
      // width so the flank rests on the snow instead of in it.
      const k = a.fall * a.fall * (3 - 2 * a.fall);
      a.obj.rotation.z = k * (Math.PI / 2) * 0.92;
      a.obj.position.y += k * (SHAPE[a.kind]?.half[0] ?? 0.3) * 0.85 - k * 0.05;
    }
  }

  /* ----------------------------------------------------------------- Update */
  update(dt: number) {
    const g = this.g;
    const p = g.player.position;
    for (const h of this.herds) if (h.t > 0) h.t -= dt;
    this.pinned = false;
    for (const a of this.animals) {
      const dx = a.pos.x - p.x;
      const dz = a.pos.z - p.z;
      const d = Math.hypot(dx, dz);
      if (a.dead) {
        if (a.fall < 1) {
          a.fall = Math.min(1, a.fall + dt / 0.9);
          this.place(a);
          if (a.fall >= 1) this.m.hunt.addCarcass(a, this.carcassCenter(a));
        }
        a.obj.visible = d < 260;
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
        if (a.kind === 'grizzly' && (a.mode === 'charge' || a.mode === 'maul' || a.mode === 'chase')) this.grizzly_(a, d, dt);
        else this.runOff(a, 0.85);
      } else if (a.kind === 'moose') this.moose_(a, d, dt);
      else if (a.kind === 'caribou') this.caribou(a, d, dt);
      else if (a.kind === 'grizzly') this.grizzly_(a, d, dt);
      else this.hare(a, d, dt);
      // Movement toward target / along heading.
      if (a.speed > 0.01) {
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
        let nx = a.pos.x + hx * a.speed * dt;
        let nz = a.pos.z + hz * a.speed * dt;
        // A charging bear at close range comes around any trunk in its way.
        const closing = a.kind === 'grizzly' && (a.mode === 'charge' || a.mode === 'bluff' || a.mode === 'chase') && d < 6;
        if (a.kind !== 'hare' && !closing) {
          const r = g.world.collision.resolve(nx, nz, RADIUS[a.kind], a.pos.y + 0.3, a.pos.y + 1.8);
          nx = r.x;
          nz = r.z;
        }
        // Animals keep inside the valley, except a bear chasing you.
        if (!(a.kind === 'grizzly' && (a.mode === 'charge' || a.mode === 'chase'))) {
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
      if (a.mixer && (d < 160 || (this.m.hunt?.scoped && d < 320))) a.mixer.update(dt);
      a.obj.visible = d < 260;
    }
  }

  /** The player is pinned down by the bear (no walking away). */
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
    a.speed = SPEED[a.kind].run * k;
    this.play(a, 'run', 0.2);
    this.syncGait(a, 'run');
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
      if (a.kind === 'moose' && dist < 30) {
        a.mode = 'charge';
        a.chargeT = 0;
        g.hud.notify('The wounded moose turns and charges. Get a tree between you!', 'alert', 4000);
      }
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
      if (a.kind === 'moose' && d < 300 && a.mode !== 'charge') {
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
    if (a.kind === 'grizzly') {
      this.pinned = false;
      if (!this.bear.recorded) this.recordBear('shot');
    }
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
   * The grizzly. ADF&G and NPS: don't run (you can't outrun a bear; running can
   * set it chasing); face it, talk calmly and back away slowly; bears may bluff
   * charge and turn away at the last second; if a brown bear attacks, play
   * dead and stay still until it leaves, but fight back if the attack persists.
   * In the game, crouching (C) and keeping still is playing dead.
   */
  private grizzly_(a: Animal, d: number, dt: number) {
    const g = this.g;
    const p = g.player.position;
    const B = this.bear;
    const playingDead = g.player.crouching && !g.player.moving && (this.m.hunt?.aim ?? 0) < 0.3;
    B.huff -= dt;
    switch (a.mode) {
      case 'charge':
      case 'bluff': {
        a.chargeT += dt;
        a.target = p.clone();
        a.speed = SPEED.grizzly.run * (a.mode === 'bluff' ? 0.85 : 1);
        this.play(a, 'run', 0.15);
        this.syncGait(a, 'run');
        if (a.mode === 'bluff' && g.player.sprinting) {
          a.mode = 'charge';
          if (!B.recorded) this.recordBear('ran');
        }
        if (a.mode === 'bluff' && d < 7) {
          // The bluff: it stops short, huffs, and turns aside.
          a.mode = 'alert';
          a.speed = 0;
          a.target = null;
          a.yaw += this.rng.next() < 0.5 ? 1.2 : -1.2;
          B.bluffed = true;
          B.calm = 0;
          g.audio.bear(false, this.pan(a), 1);
          g.hud.notify('It stopped short: a bluff charge. Stand your ground, talk calmly, back away slowly. Do not run.', 'alert', 6000);
          return;
        }
        if (d < 1.9) {
          a.mode = 'maul';
          a.timer = 0;
          a.speed = 0;
          a.target = null;
          B.still = 0;
          B.mauls++;
          g.audio.bear(true, 0, 1);
          g.hud.notify(B.mauls > 1 ? 'It caught you again. Crouch (C) and keep still, or break away and sprint.' : 'The bear is on you. Crouch (C) and keep still to play dead, or get up and sprint away (Shift).', 'alert', 6000);
          return;
        }
        if (a.chargeT > 14 && d > 45) this.bearLeaves(a, 90);
        return;
      }
      case 'chase': {
        // You broke away. A defensive bear wants you gone, not caught: it follows a
        // short way, slower than a flat-out sprint but faster than a walk, then stops.
        a.chargeT += dt;
        a.target = p.clone();
        a.speed = 3.4;
        this.play(a, 'run', 0.15);
        this.syncGait(a, 'run');
        if (d < 1.9) {
          a.mode = 'maul';
          a.timer = 0;
          a.speed = 0;
          a.target = null;
          B.still = 0;
          B.mauls++;
          g.audio.bear(true, 0, 1);
          g.hud.notify('It caught you again. Crouch (C) and keep still, or break away and sprint.', 'alert', 6000);
          return;
        }
        if ((a.chargeT > 4.5 && d > 4.5) || a.chargeT > 8 || d > 15) {
          this.bearLeaves(a, 150);
          g.hud.notify('It has stopped chasing you. Keep moving away from it, and do not go back.', 'alert', 6000);
        }
        return;
      }
      case 'maul': {
        a.timer += dt;
        // The first blow knocks you down; after that you can get up and run for it.
        this.pinned = a.timer < 1.2;
        a.speed = 0;
        a.yaw = Math.atan2(p.x - a.pos.x, p.z - a.pos.z);
        this.play(a, 'graze', 0.2);
        if (a.timer >= 1.2 && d > 3.2) {
          if (!B.recorded) this.recordBear('ran');
          a.mode = 'chase';
          a.chargeT = 0;
          g.audio.bear(true, this.pan(a), 1);
          g.hud.notify('You broke free. Sprint, and do not stop until it gives up.', 'alert', 4500);
          return;
        }
        const tick = Math.floor(a.timer / 0.9) !== Math.floor((a.timer - dt) / 0.9);
        if (playingDead) B.still += dt;
        else B.still = Math.max(0, B.still - dt * 2);
        if (tick) {
          g.survival.damage(playingDead ? 4 : 12, 'a grizzly attack (simulated)');
          g.flashDamage();
          if (Math.random() < 0.5) g.audio.bear(!playingDead, 0, 0.8);
        }
        // A defensive attack: it ends once you are no threat (or after a while regardless).
        if (B.still > 4.5 || a.timer > 9) {
          if (B.still > 4.5 && !B.recorded) this.recordBear('played-dead');
          else if (!B.recorded) this.recordBear('fought');
          this.bearLeaves(a, 120);
          g.hud.notify(B.still > 4.5 ? 'The bear sniffs at you, huffs, and moves off. Stay still until it is gone.' : 'The bear breaks off and moves away.', 'alert', 6000);
        }
        return;
      }
      case 'leave': {
        a.timer -= dt;
        if (!a.target) a.target = a.home.clone();
        a.speed = SPEED.grizzly.walk * 1.4;
        this.play(a, 'walk');
        this.syncGait(a, 'walk');
        if (a.timer <= 0 && d > 70) {
          a.mode = 'graze';
          a.timer = this.rng.range(5, 12);
        }
        // Still too close and the player comes at it again.
        if (a.timer < 60 && d < 10) this.startCharge(a);
        return;
      }
      case 'alert': {
        a.speed = 0;
        a.target = null;
        this.play(a, 'idle');
        const want = Math.atan2(p.x - a.pos.x, p.z - a.pos.z);
        let dy = want - a.yaw;
        while (dy > Math.PI) dy -= Math.PI * 2;
        while (dy < -Math.PI) dy += Math.PI * 2;
        a.yaw += Math.max(-dt * 1.2, Math.min(dt * 1.2, dy));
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
        if (d < 18 && !B.bluffed) {
          a.mode = 'bluff';
          a.chargeT = 0;
          g.audio.bear(true, this.pan(a), 1);
          return;
        }
        if (d < 11) {
          this.startCharge(a);
          return;
        }
        // Backing away slowly while it watches calms it.
        if (d > B.lastDist + 0.02 * dt * 60 && !g.player.sprinting) B.calm += dt;
        else if (d < B.lastDist - 0.02) B.calm = Math.max(0, B.calm - dt * 0.5);
        B.lastDist = d;
        a.timer += dt;
        if (d > 70 || B.calm > 6 || (a.timer > 30 && d > 30)) {
          if (!B.recorded && B.calm > 3) this.recordBear('backed-away');
          this.bearLeaves(a, 30);
        }
        return;
      }
      default: {
        // Roaming near its den, digging at the snow.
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

  private startCharge(a: Animal) {
    a.mode = 'charge';
    a.chargeT = 0;
    this.g.audio.bear(true, this.pan(a), 1);
  }

  private bearLeaves(a: Animal, seconds: number) {
    a.mode = 'leave';
    a.timer = seconds;
    a.target = null;
    this.pinned = false;
  }

  private recordBear(choice: 'backed-away' | 'ran' | 'played-dead' | 'fought' | 'shot') {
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

  /** The moose: browse, and defend its space when crowded (ADF&G warning signs). */
  private moose_(a: Animal, d: number, dt: number) {
    const g = this.g;
    const p = g.player.position;
    if (a.mode === 'charge') {
      a.chargeT += dt;
      a.target = p.clone();
      a.speed = SPEED.moose.run;
      this.play(a, 'run', 0.2);
      this.syncGait(a, 'run');
      if (d < 1.9) {
        // Contact: knocked down (simulated).
        g.survival.damage(28, 'a moose charge (simulated)');
        g.survival.stamina = 0;
        g.hud.notify('The moose knocked you into the snow (simulated injury)', 'alert', 6000);
        this.endCharge(a);
        this.recordMoose('charged');
      } else if (a.chargeT > 4.5 || d > 28 || this.treeBetween(a.pos, p)) {
        this.endCharge(a);
        this.recordMoose('charged');
      }
      return;
    }
    // Spooked by a shot: trots off.
    if (a.mode === 'flee') {
      a.timer -= dt;
      this.runOff(a, a.bleed > 0 ? 0.8 : 0.6);
      // Then it slows and stands (a wounded one beds down where it stops).
      if (a.timer <= 0) {
        a.mode = a.bleed > 0 ? 'idle' : 'graze';
        a.home = a.pos.clone();
        a.timer = this.rng.range(4, 10);
        a.target = null;
      }
      return;
    }
    // Crowded? ADF&G: too close if it stops what it is doing, lays its ears back, licks its lips or raises its hackles.
    const near = d < 22;
    if (near) {
      if (a.mode !== 'alert') {
        a.mode = 'alert';
        a.speed = 0;
        a.target = null;
        this.play(a, 'idle');
        if (!this.moose.alerted) {
          this.moose.alerted = true;
          this.m.thought('A moose. It has stopped feeding and is watching me.', 4500);
        }
      }
      // Turn to face the player.
      const want = Math.atan2(p.x - a.pos.x, p.z - a.pos.z);
      let dy = want - a.yaw;
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      a.yaw += Math.max(-dt * 1.5, Math.min(dt * 1.5, dy));
      a.crowd += dt * (d < 9 ? 2.5 : d < 14 ? 1 : 0.2);
      if (a.crowd > 2.5 && !this.told.signs) {
        this.told.signs = true;
        g.hud.notify('Its ears are back and the hair on its neck is up. Too close.', 'alert', 5000);
      }
      if (a.crowd > 6 || d < 5) {
        a.mode = 'charge';
        a.chargeT = 0;
        g.hud.notify('The moose is charging. Run, and get a tree between you!', 'alert', 4000);
      }
      return;
    }
    if (a.mode === 'alert') {
      a.crowd = Math.max(0, a.crowd - dt);
      if (d > 32) {
        if (!this.moose.recorded) this.recordMoose('gave-space');
        a.mode = 'graze';
        a.timer = this.rng.range(4, 10);
      }
      return;
    }
    this.browse(a, dt, 30);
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

  private endCharge(a: Animal) {
    a.mode = 'alert';
    a.crowd = 0;
    a.speed = 0;
    a.target = null;
    a.home = a.pos.clone();
    this.play(a, 'idle');
  }

  private recordMoose(choice: 'gave-space' | 'charged') {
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
