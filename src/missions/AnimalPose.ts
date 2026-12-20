/**
 * Procedural poses layered over the baked Blender clips (idle, walk, run,
 * graze), for what those clips do not cover: a moose or bear laying its ears
 * back and dropping its head, a moose striking forward with its front hooves,
 * a bear braking hard at the end of a bluff charge, and a bear biting or
 * sniffing at someone on the ground. Each frame, after the mixer has posed the
 * skeleton, extra rotations are applied to a few bones. They are given in the
 * animal's own frame (the models face -Z, x is the animal's right), so the same
 * numbers work for every bone whatever its local axes.
 *
 * Pitch is about the animal's side axis: positive raises the nose, swings a
 * hanging leg forward and tips an upright ear back. Yaw is about its up axis.
 * Angles in degrees; timings and angles are animation choices, not data.
 */
import * as THREE from 'three';

export type Act = '' | 'threat' | 'strike' | 'brace' | 'bite' | 'sniff';
type Rot = [number, number];
interface Pose {
  rot: Record<string, Rot>;
  /** Raise the whole skeleton (m), to keep the hind feet down while it rears. */
  lift: number;
}

/** Parents before children. */
const ORDER = ['hips', 'pelvis_L', 'pelvis_R', 'chest', 'neck1', 'neck2', 'head', 'ear_L', 'ear_R', 'humerus_L', 'humerus_R', 'radius_L', 'radius_R'];
const D2R = Math.PI / 180;
const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);

const sm = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const bump = (x: number, c: number, w: number) => Math.exp(-(((x - c) / w) ** 2));

/** Length of one front-hoof strike (s). */
export const STRIKE_PERIOD = 1.0;
/** Point in the strike when the hooves come down (fraction of the period). */
export const STRIKE_HIT = 0.5;
/** Length of one bite (s), and when in it the jaws close. */
export const BITE_PERIOD = 0.9;
export const BITE_HIT = 0.45;

/** Ears laid back flat against the head and neck (k: 0..1). They stand out to the sides, so they swing back about the up axis. */
function ears(rot: Record<string, Rot>, k: number) {
  rot.ear_L = [25 * k, 65 * k];
  rot.ear_R = [25 * k, -65 * k];
}

function pose(act: Act, t: number, kind: string): Pose {
  const rot: Record<string, Rot> = {};
  let lift = 0;
  const moose = kind === 'moose';
  switch (act) {
    case 'threat': {
      // Ears laid back, head dropped and pushed forward; a bear swings its head.
      rot.neck1 = [moose ? -14 : -12, 0];
      rot.neck2 = [0, moose ? 0 : 9 * Math.sin(t * 1.7)];
      rot.head = [moose ? 9 : -4, 0];
      ears(rot, moose ? 1 : 0.8);
      break;
    }
    case 'strike': {
      // Rears a little and kicks forward with the front hooves, one just after the other.
      const s = (t % STRIKE_PERIOD) / STRIKE_PERIOD;
      const rear = 24 * (sm(0, 0.32, s) - sm(0.42, 0.62, s));
      rot.hips = [rear, 0];
      rot.pelvis_L = [-rear, 0];
      rot.pelvis_R = [-rear, 0];
      rot.neck1 = [-12 - 0.5 * rear, 0];
      rot.head = [8, 0];
      ears(rot, 1.00);
      for (const [side, lag] of [['L', 0], ['R', 0.06]] as const) {
        const u = s - lag;
        const tuck = sm(0.05, 0.3, u) - sm(0.38, 0.5, u);
        const reach = bump(u, STRIKE_HIT, 0.1);
        rot['humerus_' + side] = [55 * tuck + 28 * reach, 0];
        rot['radius_' + side] = [-95 * tuck - 4 * reach, 0];
      }
      lift = (moose ? 0.42 : 0.36) * Math.sin(rear * D2R);
      break;
    }
    case 'brace': {
      // Braking hard: forelegs thrust out in front, head low, ears back.
      rot.hips = [-5, 0];
      rot.humerus_L = [20, 0];
      rot.humerus_R = [16, 0];
      rot.radius_L = [-6, 0];
      rot.radius_R = [-4, 0];
      rot.neck1 = [-14, 0];
      rot.head = [-10, 0];
      ears(rot, 0.93);
      break;
    }
    case 'bite': {
      // Over someone on the ground: lunges down to bite, a forepaw raised and brought down.
      const s = (t % BITE_PERIOD) / BITE_PERIOD;
      const lunge = bump(s, BITE_HIT, 0.13);
      const wind = bump(s, 0.18, 0.12);
      rot.hips = [-6, 0];
      rot.neck1 = [-30 - 18 * lunge + 8 * wind, 0];
      rot.neck2 = [0, 12 * Math.sin(t * 2.1)];
      rot.head = [-8 - 15 * lunge, 0];
      ears(rot, 1.00);
      const side = Math.floor(t / BITE_PERIOD) % 2 ? 'L' : 'R';
      rot['humerus_' + side] = [40 * wind - 10 * lunge, 0];
      rot['radius_' + side] = [-60 * wind, 0];
      break;
    }
    case 'sniff': {
      // Nose down over a still body, slowly moving along it.
      rot.hips = [-4, 0];
      rot.neck1 = [-38 + 4 * Math.sin(t * 1.3), 0];
      rot.neck2 = [0, 14 * Math.sin(t * 0.7)];
      rot.head = [-6 + 5 * Math.sin(t * 2.5), 0];
      ears(rot, 0.36);
      break;
    }
  }
  return { rot, lift };
}

export class PoseLayer {
  act: Act = '';
  /** Seconds in the current act. */
  t = 0;
  private w = 0;
  private prev: Act = '';
  private prevT = 0;
  private prevW = 0;
  private bones: Record<string, THREE.Object3D> = {};
  /** Each bone's rotation as loaded: bones without animation tracks (gltfpack drops constant ones) keep it. */
  private base: Record<string, THREE.Quaternion> = {};
  private root: THREE.Object3D | null;
  private rootY: number;
  private qa = new THREE.Quaternion();
  private qb = new THREE.Quaternion();
  private qr = new THREE.Quaternion();
  private qt = new THREE.Quaternion();

  constructor(private obj: THREE.Object3D, private kind: string) {
    for (const n of ORDER) {
      const b = obj.getObjectByName(n);
      if (b) {
        this.bones[n] = b;
        this.base[n] = b.quaternion.clone();
      }
    }
    this.root = obj.getObjectByName('root') ?? null;
    this.rootY = this.root?.position.y ?? 0;
  }

  set(act: Act) {
    if (act === this.act) return;
    this.prev = this.act;
    this.prevT = this.t;
    this.prevW = this.w;
    this.act = act;
    this.t = 0;
    this.w = 0;
  }

  /** Undo last frame's pose; call before the mixer update, which only rewrites animated bones. */
  reset() {
    for (const [n, q] of Object.entries(this.base)) this.bones[n].quaternion.copy(q);
  }

  /** Advance the timers; when `apply`, pose the skeleton (call right after the mixer update). */
  update(dt: number, apply: boolean) {
    this.t += dt;
    this.prevT += dt;
    this.w = Math.min(1, this.w + dt / 0.25);
    this.prevW = Math.max(0, this.prevW - dt / 0.25);
    if (!apply) return;
    const sum: Record<string, Rot> = {};
    let lift = 0;
    const add = (act: Act, t: number, w: number) => {
      if (!act || w <= 0) return;
      const k = w * w * (3 - 2 * w);
      const p = pose(act, t, this.kind);
      for (const [n, r] of Object.entries(p.rot)) {
        const s = (sum[n] ??= [0, 0]);
        s[0] += r[0] * k;
        s[1] += r[1] * k;
      }
      lift += p.lift * k;
    };
    add(this.act, this.t, this.w);
    add(this.prev, this.prevT, this.prevW);
    if (this.root) this.root.position.y = this.rootY + lift;
    const inv = this.obj.getWorldQuaternion(this.qa).invert();
    for (const n of ORDER) {
      const r = sum[n];
      const b = this.bones[n];
      if (!r || !b?.parent || (Math.abs(r[0]) < 0.01 && Math.abs(r[1]) < 0.01)) continue;
      // The parent's rotation in the animal's frame, P; then local' = P^-1 * R * P * local.
      const P = b.parent.getWorldQuaternion(this.qb).premultiply(inv);
      this.qr.setFromAxisAngle(Y, r[1] * D2R).multiply(this.qt.setFromAxisAngle(X, r[0] * D2R));
      this.qt.copy(P).invert().multiply(this.qr).multiply(P).multiply(b.quaternion);
      b.quaternion.copy(this.qt);
    }
  }
}
