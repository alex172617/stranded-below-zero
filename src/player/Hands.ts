/**
 * First-person hands: a rigged viewmodel drawn in its own scene and camera.
 *
 *  - Model: one right hand and forearm on a 17-bone rig (forearm, hand, three
 *    bones per finger and thumb) with three skinned meshes: five-finger
 *    insulated gloves, mittens, and a bare hand. Built in Blender from code
 *    (scripts/blender/hands.py). The left hand is the same rig mirrored.
 *  - Materials are shaded here: charcoal softshell fabric with a reinforced,
 *    pebbled palm and thumb patch edged with stitching and a ribbed gauntlet
 *    cuff for gloves and mittens; skin with nails for the bare hand. Snow
 *    collects on upward-facing fabric in falling snow; bare skin reddens, then
 *    pales, with frostbite risk. Jacket sleeves (fleece, then the parka) end in
 *    a cuff over the glove.
 *  - Viewmodel: its own scene and camera with an independent field of view,
 *    drawn after the world over a cleared depth buffer so the hands never clip
 *    into walls. The world's sun, sky, image lighting and nearest lamps and
 *    fires are copied in each frame, so the hands are lit like the world.
 *  - Grips: each held item belongs to a grip category with a contact shape
 *    (cylinder or box). A small solver closes every finger joint by joint
 *    until it touches that shape, and the thumb until it touches the shape or
 *    the fingers, so fingers wrap the item and never pass through it. Results
 *    are cached per item and handwear.
 *  - Items attach to the hand bone, each with its own position and rotation
 *    offsets (ITEM_GRIPS), so they move exactly with the hand.
 *  - Animations: raise and lower on equip and unequip, fingers closing into
 *    the grip, walking sway and lag when turning, sprinting, hands to the heat,
 *    drinking, eating, reading the map, lighting a flare, using items, a look
 *    at newly put-on gloves, riding with both hands on the handlebar, and
 *    trembling when cold. When idle and empty-handed the hands are hidden.
 */
import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import type { Assets } from '../core/Assets';
import { makeItemModel, RIFLE } from '../world/ItemModels';

export type HandAction = 'drink' | 'eat' | 'map' | 'look' | 'use' | 'ignite';
export type Handwear = 'bare' | 'gloves' | 'mittens';

export interface HandState {
  visible: boolean;
  moving: boolean;
  sprinting: boolean;
  /** Walk cycle phase (radians, two steps per 2π). */
  phase: number;
  warmth: number;
  frost: number;
  handwear: Handwear;
  parka: boolean;
  /** Item to show in the right hand, if any. */
  held: string | null;
  /** 0..1 heat from a stove or fire the player can hold their hands to. */
  heat: number;
  /** 0..1 snowfall reaching the player (0 indoors). */
  snow: number;
  reducedMotion: boolean;
  /** Riding the snowmachine: both hands on the handlebar; 0..1 speed for the vibration. */
  riding?: number | null;
  /** The rifle: 0 carried low and ready, 1 at the shoulder; and its recoil (1 at the shot, decaying). */
  aim?: number;
  recoil?: number;
  /** Chopping with the hatchet: swing phase 0..1 (the blade lands at 0.6), or null. */
  chop?: number | null;
}

/** Light sources the viewmodel copies from the world. */
export interface WorldLights {
  scene: THREE.Scene;
  camera: THREE.Camera;
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
}

/* ------------------------------------------------------------------ rig data */
const DIGITS = ['thumb', 'index', 'middle', 'ring', 'pinky'] as const;
type Digit = (typeof DIGITS)[number];
const FINGERS: Digit[] = ['index', 'middle', 'ring', 'pinky'];
/** Distal segment length (the rig has no tip bone). Matches hands.py. */
const TIP: Record<Digit, number> = { thumb: 0.027, index: 0.022, middle: 0.023, ring: 0.022, pinky: 0.019 };
/** Finger radius at the knuckle and at the tip, bare (hands.py). */
const RADIUS: Record<Digit, [number, number]> = { thumb: [0.0112, 0.0085], index: [0.0088, 0.007], middle: [0.009, 0.0072], ring: [0.0085, 0.0068], pinky: [0.0075, 0.0062] };
const THICK: Record<Handwear, number> = { bare: 0, gloves: 0.0026, mittens: 0.0045 };
/** The thumb's nail side in rig space (glTF axes; hands.py THUMB_NAIL). */
const THUMB_NAIL = new THREE.Vector3(-0.55, 0.83, 0.05).normalize();
/** Joint flexion limits (radians): knuckle, middle joint, end joint. */
const FLEX_MAX: Record<Digit, [number, number, number]> = {
  thumb: [0.7, 0.9, 1.1],
  index: [1.45, 1.65, 1.1],
  middle: [1.5, 1.7, 1.15],
  ring: [1.55, 1.72, 1.15],
  pinky: [1.6, 1.75, 1.15],
};

/** Joint angles for one hand: flexion per joint, thumb opposition and finger spread. */
interface HandPose {
  f: Record<Digit, [number, number, number]>;
  opp: number;
  spread: number;
}

const pose = (thumb: number[], fingers: number[][], opp: number, spread = 0): HandPose => ({
  f: {
    thumb: thumb as [number, number, number],
    index: fingers[0] as [number, number, number],
    middle: fingers[1] as [number, number, number],
    ring: fingers[2] as [number, number, number],
    pinky: fingers[3] as [number, number, number],
  },
  opp,
  spread,
});
const copyPose = (p: HandPose): HandPose => JSON.parse(JSON.stringify(p));

const RELAXED = pose([0.1, 0.15, 0.2], [[0.25, 0.35, 0.2], [0.3, 0.4, 0.22], [0.35, 0.45, 0.25], [0.42, 0.5, 0.28]], 0.25, 0.02);
const OPEN = pose([-0.1, 0.0, 0.05], [[0.06, 0.08, 0.05], [0.06, 0.08, 0.05], [0.08, 0.1, 0.06], [0.1, 0.12, 0.08]], 0.05, 0.12);
const LOOSE_FIST = pose([0.3, 0.5, 0.5], [[1.0, 1.2, 0.7], [1.05, 1.25, 0.72], [1.1, 1.3, 0.75], [1.15, 1.35, 0.8]], 0.7, 0);

/* ------------------------------------------------------------------ grips */
type Proxy =
  | { kind: 'cyl'; c: THREE.Vector3; u: THREE.Vector3; r: number; h: number }
  | { kind: 'box'; c: THREE.Vector3; q: THREE.Quaternion; half: THREE.Vector3 };

/** How the hand closes on an item. */
type Category = 'power' | 'bottle' | 'bar' | 'flat' | 'pinch' | 'sheet';

interface ItemGrip {
  cat: Category;
  /** Grip axis in model space (cylinder axis, or the box side that runs across the palm). */
  axis: [number, number, number];
  /** Model-space direction that should face away from the palm (back of the hand). */
  up: [number, number, number];
  /** Model-space point the hand closes around. */
  at: [number, number, number];
  /** Cylinder radius. */
  r?: number;
  /** Box half sizes along (axis, up, third). */
  half?: [number, number, number];
  /** Half length of the gripped part (cylinders). */
  len?: number;
  /** Extra rotation of the item about the grip axis, and a slide along it (per item). */
  spin?: number;
  slide?: number;
  /** Where the grip sits on screen: viewmodel camera space, metres (x right, y up, z toward the viewer). */
  p: [number, number, number];
  /** Viewmodel direction the item leaves the hand on the thumb side (along the grip axis). */
  fwd: [number, number, number];
  /** Viewmodel direction the back of the hand faces (the wrist and forearm follow from the grip). */
  back: [number, number, number];
}

/**
 * Per-item grips. Model axes come from world/ItemModels.ts. Placements are in
 * viewmodel camera space at the default viewmodel field of view: held items
 * sit in the lower right, clear of the hotbar and the vitals.
 */
/**
 * The back of the hand faces out to the right and a little away, the palm in toward
 * you: the neutral wrist at the end of a forearm reaching forward and left (FOREARM).
 */
const PALM_IN: [number, number, number] = [0.8, 0.1, -0.55];
// Items turn in the hand (spin, about the grip axis) so their face or label is toward you.
const ITEM_GRIPS: Record<string, ItemGrip> = {
  flashlight: { cat: 'power', axis: [1, 0, 0], up: [0, 1, 0], at: [0.045, 0.02, 0], r: 0.016, len: 0.05, p: [0.2, -0.1, -0.42], fwd: [-0.38, 0.22, -0.9], back: [0.75, 0.6, -0.2] },
  axe: { cat: 'power', axis: [-1, 0, 0], up: [0, 0, 1], at: [-0.12, 0.0135, 0], r: 0.012, len: 0.06, p: [0.2, -0.12, -0.43], fwd: [-0.25, 0.85, -0.45], back: [0.8, 0.15, -0.55] },
  flare: { cat: 'power', axis: [-1, 0, 0], up: [0, 1, 0], at: [-0.06, 0.018, 0], r: 0.018, len: 0.05, p: [0.2, -0.1, -0.42], fwd: [-0.35, 0.55, -0.75], back: [0.85, 0.35, -0.1] },
  water: { cat: 'bottle', axis: [0, -1, 0], up: [1, 0, 0], at: [0, 0.1, 0], r: 0.038, len: 0.08, p: [0.2, -0.1, -0.43], fwd: [-0.1, 1, -0.1], back: PALM_IN },
  campstove: { cat: 'bottle', axis: [0, -1, 0], up: [1, 0, 0], at: [0, 0.05, 0], r: 0.055, len: 0.05, p: [0.21, -0.11, -0.45], fwd: [-0.1, 1, -0.1], back: PALM_IN },
  tablets: { cat: 'bottle', spin: 2.6, axis: [0, -1, 0], up: [1, 0, 0], at: [0, 0.035, 0], r: 0.0225, len: 0.035, p: [0.19, -0.1, -0.4], fwd: [-0.1, 1, -0.1], back: PALM_IN },
  food: { cat: 'bar', spin: -Math.PI / 2, axis: [-1, 0, 0], up: [0, 1, 0], at: [0.0, 0.031, 0], half: [0.06, 0.032, 0.026], p: [0.2, -0.1, -0.42], fwd: [-0.15, 1, -0.2], back: PALM_IN },
  firekit: { cat: 'bar', axis: [-1, 0, 0], up: [0, 1, 0], at: [0, 0.019, 0], half: [0.051, 0.019, 0.036], p: [0.2, -0.1, -0.42], fwd: [-0.15, 1, -0.2], back: PALM_IN },
  battery: { cat: 'bar', axis: [-1, 0, 0], up: [0, 1, 0], at: [0, 0.017, 0], half: [0.037, 0.017, 0.0375], p: [0.2, -0.1, -0.42], fwd: [-0.15, 1, -0.2], back: PALM_IN },
  handwarmer: { cat: 'bar', axis: [-1, 0, 0], up: [0, 1, 0], at: [0.0, 0.015, 0.01], half: [0.05, 0.016, 0.065], p: [0.2, -0.1, -0.42], fwd: [-0.15, 1, -0.2], back: PALM_IN },
  firstaid: { cat: 'flat', axis: [1, 0, 0], up: [0, -1, 0], at: [0, 0.045, 0], half: [0.11, 0.045, 0.075], p: [0.24, -0.11, -0.56], fwd: [0.95, 0.15, -0.1], back: [0.05, -1, 0.45] },
  compass: { cat: 'flat', axis: [1, 0, 0], up: [0, -1, 0], at: [0, 0.006, 0.01], half: [0.036, 0.007, 0.06], p: [0.15, -0.11, -0.4], fwd: [0.95, 0.15, -0.1], back: [0.05, -1, 0.35] },
  sparkplug: { cat: 'bottle', spin: Math.PI, axis: [0, -1, 0], up: [1, 0, 0], at: [0, 0.05, 0], r: 0.016, len: 0.035, p: [0.19, -0.1, -0.4], fwd: [-0.1, 1, -0.1], back: PALM_IN },
  snare: { cat: 'pinch', axis: [1, 0, 0], up: [0, 1, 0], at: [-0.045, 0.004, 0], half: [0.012, 0.004, 0.012], p: [0.19, -0.09, -0.4], fwd: [-0.15, 1, -0.2], back: PALM_IN },
  fuse: { cat: 'pinch', axis: [1, 0, 0], up: [0, 1, 0], at: [0, 0.012, 0], half: [0.035, 0.012, 0.012], p: [0.19, -0.09, -0.4], fwd: [-0.15, 1, -0.2], back: PALM_IN },
  // The rifle: the right hand around the wrist of the stock, the muzzle leaving the thumb side.
  rifle: { cat: 'power', axis: [-1, 0, 0], up: [0, 0, 1], at: [RIFLE.grip.x, RIFLE.grip.y, 0], r: 0.021, len: 0.045, spin: -0.15, p: [0.16, -0.17, -0.3], fwd: [-0.1, 0.02, -1], back: [1, 0.2, 0.15] },
  // Not an item: the rifle's fore-end, for the supporting left hand.
  rifleSupport: { cat: 'power', axis: [1, 0, 0], up: [0, 1, 0], at: [0, 0, 0], r: 0.022, len: 0.05, p: [0, 0, 0], fwd: [0, 0, -1], back: [0, 1, 0] },
  map: { cat: 'sheet', axis: [1, 0, 0], up: [0, 1, 0], at: [0, 0.003, 0], half: [0.06, 0.003, 0.06], p: [0, 0, 0], fwd: [0, 0, -1], back: [0, 1, 0] },
};
/** Items with a model worth holding up. */
const HOLDABLE = new Set(Object.keys(ITEM_GRIPS).filter((k) => k !== 'map' && k !== 'rifleSupport'));

/**
 * Contact shape for an item's grip, and its frame, in rig space (glTF axes:
 * x toward the little finger, y out of the back of the hand, z toward the wrist).
 */
function proxyFor(g: ItemGrip): { proxy: Proxy; frame: THREE.Matrix4; opp: number; thumbDir: 1 | -1; fingerCap: number } {
  const palm = 0.0205; // palm surface below the bone plane (glove thickness included)
  let c: THREE.Vector3;
  let u: THREE.Vector3;
  let opp = 0.6;
  let thumbDir: 1 | -1 = 1;
  let proxy: Proxy;
  let fingerCap = 1;
  const Y = new THREE.Vector3(0, 1, 0);
  switch (g.cat) {
    case 'power':
    case 'bottle': {
      const r = g.r ?? 0.016;
      // A handle runs diagonally across the palm, from the index knuckle to the heel of the hand.
      const tilt = g.cat === 'power' ? 0.95 : 0.12;
      u = new THREE.Vector3(1, 0, tilt).normalize();
      c = new THREE.Vector3(-0.004, -palm - r - 0.001, -0.083 + r * 0.9);
      proxy = { kind: 'cyl', c, u, r, h: Math.max(g.len ?? 0.05, 0.06) };
      opp = g.cat === 'power' ? 0.75 : 0.45;
      break;
    }
    case 'bar': {
      const h = g.half!;
      u = new THREE.Vector3(1, 0, 0.12).normalize();
      c = new THREE.Vector3(-0.004, -palm - h[1] - 0.001, -0.078 + Math.max(0, 0.03 - h[2]));
      proxy = { kind: 'box', c, q: quatFromAxes(u, Y), half: new THREE.Vector3(...h) };
      opp = 0.7;
      break;
    }
    case 'flat': {
      // Resting on the palm, fingers curling over the far edge.
      const h = g.half!;
      u = new THREE.Vector3(1, 0, 0);
      c = new THREE.Vector3(0.0, -palm - h[1] - 0.001, -0.116 + h[2]);
      proxy = { kind: 'box', c, q: quatFromAxes(u, Y), half: new THREE.Vector3(...h) };
      opp = 0.1;
      fingerCap = 0.9;
      break;
    }
    case 'pinch': {
      const h = g.half!;
      u = new THREE.Vector3(0, 0, -1);
      c = new THREE.Vector3(-0.03, -0.038, -0.125);
      proxy = { kind: 'box', c, q: quatFromAxes(u, new THREE.Vector3(1, 0, 0)), half: new THREE.Vector3(...h) };
      opp = 1.0;
      break;
    }
    case 'sheet':
    default: {
      // A sheet against the finger pads, the thumb pressing it from the palm side.
      u = new THREE.Vector3(1, 0, 0);
      c = new THREE.Vector3(0.01, -0.0185, -0.15);
      proxy = { kind: 'box', c, q: new THREE.Quaternion(), half: new THREE.Vector3(0.06, 0.0015, 0.06) };
      opp = 0.55;
      thumbDir = -1;
      break;
    }
  }
  const frame = new THREE.Matrix4().compose(c, quatFromAxes(u, g.cat === 'pinch' ? new THREE.Vector3(1, 0, 0) : Y), new THREE.Vector3(1, 1, 1));
  return { proxy, frame, opp, thumbDir, fingerCap };
}

/** Rotation whose x axis is `x` and whose y axis is `y` made orthogonal to it. */
function quatFromAxes(x: THREE.Vector3, y: THREE.Vector3): THREE.Quaternion {
  const X = x.clone().normalize();
  const Yv = y.clone().addScaledVector(X, -y.dot(X)).normalize();
  const Z = new THREE.Vector3().crossVectors(X, Yv);
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(X, Yv, Z));
}

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();
const _q1 = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();

function sdf(p: THREE.Vector3, s: Proxy): number {
  if (s.kind === 'cyl') {
    const v = _v1.subVectors(p, s.c);
    const a = v.dot(s.u);
    const radial = v.addScaledVector(s.u, -a).length();
    const dx = radial - s.r;
    const dy = Math.abs(a) - s.h;
    return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0);
  }
  const l = _v1.subVectors(p, s.c).applyQuaternion(_q1.copy(s.q).invert());
  const dx = Math.abs(l.x) - s.half.x;
  const dy = Math.abs(l.y) - s.half.y;
  const dz = Math.abs(l.z) - s.half.z;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0), Math.max(dz, 0)) + Math.min(Math.max(dx, dy, dz), 0);
}

/** Closest distance between two segments (sampled; precise enough for contact). */
function segDist(a1: THREE.Vector3, b1: THREE.Vector3, a2: THREE.Vector3, b2: THREE.Vector3): number {
  let best = 1e9;
  const ab = _v4.subVectors(b2, a2);
  const l2 = Math.max(ab.lengthSq(), 1e-9);
  for (let i = 0; i <= 4; i++) {
    _v3.lerpVectors(a1, b1, i / 4);
    const t = Math.max(0, Math.min(1, _v2.subVectors(_v3, a2).dot(ab) / l2));
    best = Math.min(best, _v2.copy(a2).addScaledVector(ab, t).distanceTo(_v3));
  }
  return best;
}

/* ------------------------------------------------------------------ the rig */
interface BoneInfo {
  bone: THREE.Bone;
  rest: THREE.Quaternion;
  /** Flexion axis in the bone's local frame. */
  flex: THREE.Vector3;
}

/** A cloned rig with its skinned meshes and helpers to pose it. */
class Rig {
  readonly root: THREE.Object3D;
  readonly bones = new Map<string, BoneInfo>();
  readonly meshes: Record<Handwear, THREE.SkinnedMesh>;
  readonly hand: THREE.Bone;
  /** Thumb opposition and finger spread axes in the hand bone's frame. */
  private oppAxis = new THREE.Vector3();
  private spreadAxis = new THREE.Vector3();
  /** Rest direction of each distal bone in its own frame, for the fingertip. */
  private tipDir = new Map<Digit, THREE.Vector3>();
  private handRest = new THREE.Quaternion();
  private handRig = new THREE.Quaternion();

  constructor(src: THREE.Object3D) {
    this.root = cloneSkinned(src);
    const all: THREE.Object3D[] = [];
    this.root.traverse((o) => all.push(o));
    const find = (n: string) => {
      const b = all.find((o) => (o as THREE.Bone).isBone && o.name === n);
      if (!b) throw new Error(`hands.glb: bone ${n} missing`);
      return b as THREE.Bone;
    };
    const mesh = (n: string) => {
      // gltfpack drops the names of skinned mesh nodes; the material names survive.
      const m = all.find((o) => (o as THREE.SkinnedMesh).isSkinnedMesh && (o.name.startsWith(n) || ((o as THREE.Mesh).material as THREE.Material).name?.startsWith(n)));
      if (!m) throw new Error(`hands.glb: mesh ${n} missing`);
      return m as THREE.SkinnedMesh;
    };
    this.meshes = { gloves: mesh('hand_glove'), mittens: mesh('hand_mitten'), bare: mesh('hand_bare') };
    this.hand = find('hand');
    this.root.updateMatrixWorld(true);
    const rootInv = new THREE.Matrix4().copy(this.root.matrixWorld).invert();
    const worldQ = (o: THREE.Object3D) => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().multiplyMatrices(rootInv, o.matrixWorld));
    const worldP = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3()).applyMatrix4(rootInv);
    for (const d of DIGITS) {
      const bs = [1, 2, 3].map((i) => find(`${d}${i}`));
      const heads = bs.map(worldP);
      for (let i = 0; i < 3; i++) {
        const dir = (i < 2 ? heads[i + 1].clone().sub(heads[i]) : heads[2].clone().sub(heads[1])).normalize();
        const palmward = d === 'thumb' ? THUMB_NAIL.clone().negate() : new THREE.Vector3(0, -1, 0);
        const axisRoot = new THREE.Vector3().crossVectors(dir, palmward).normalize();
        const wqInv = worldQ(bs[i]).invert();
        this.bones.set(`${d}${i + 1}`, { bone: bs[i], rest: bs[i].quaternion.clone(), flex: axisRoot.applyQuaternion(wqInv) });
        if (i === 2) this.tipDir.set(d, dir.clone().applyQuaternion(wqInv));
      }
    }
    this.handRest.copy(this.hand.quaternion);
    this.handRig.copy(worldQ(this.hand));
    const handInv = worldQ(this.hand).invert();
    this.oppAxis.set(0, 0, 1).applyQuaternion(handInv);
    this.spreadAxis.set(0, 1, 0).applyQuaternion(handInv);
    for (const m of Object.values(this.meshes)) {
      m.frustumCulled = false;
      m.castShadow = false;
      m.receiveShadow = false;
    }
  }

  apply(p: HandPose, mittens: boolean) {
    for (const d of DIGITS) {
      // Inside a mitten the fingers move together.
      const a = mittens && d !== 'thumb' ? p.f.middle : p.f[d];
      const fi = FINGERS.indexOf(d);
      for (let i = 0; i < 3; i++) {
        const b = this.bones.get(`${d}${i + 1}`)!;
        _q1.setFromAxisAngle(b.flex, a[i]);
        b.bone.quaternion.copy(b.rest).multiply(_q1);
        if (i === 0) {
          if (d === 'thumb') {
            _q2.setFromAxisAngle(this.oppAxis, p.opp);
            b.bone.quaternion.premultiply(_q2);
          } else if (!mittens) {
            _q2.setFromAxisAngle(this.spreadAxis, (fi - 1.3) * -p.spread);
            b.bone.quaternion.premultiply(_q2);
          }
        }
      }
    }
  }

  /** Bends the wrist: `q` is the hand's rotation about the wrist in rig (forearm) space. */
  setWrist(q: THREE.Quaternion) {
    // local = restLocal · HR⁻¹ · q · HR, HR being the hand bone's rest rotation in rig space.
    this.hand.quaternion.copy(this.handRest).multiply(_q1.copy(this.handRig).invert()).multiply(q).multiply(this.handRig);
  }

  /** Joint positions in rig space for a digit: base, two joints, fingertip (root must be unparented). */
  chain(d: Digit, out: THREE.Vector3[]) {
    for (let i = 0; i < 3; i++) this.bones.get(`${d}${i + 1}`)!.bone.getWorldPosition(out[i]);
    const last = this.bones.get(`${d}3`)!.bone;
    out[3].copy(this.tipDir.get(d)!).multiplyScalar(TIP[d]).applyMatrix4(last.matrixWorld);
  }

  /** A frame given in rig space, expressed in the hand bone's local frame (the root must be unparented, at rest). */
  anchorFor(frameRig: THREE.Matrix4): THREE.Matrix4 {
    this.root.updateMatrixWorld(true);
    return new THREE.Matrix4().copy(this.hand.matrixWorld).invert().multiply(frameRig);
  }
}

/** Closes each digit around the contact shape (see the file comment). */
function solveGrip(rig: Rig, g: ItemGrip, wear: Handwear): HandPose {
  const { proxy, opp, thumbDir, fingerCap } = proxyFor(g);
  const p = copyPose(RELAXED);
  p.opp = opp;
  p.spread = 0;
  if (g.cat === 'sheet') {
    for (const d of FINGERS) p.f[d] = [0.12, 0.15, 0.1];
    p.f.thumb = [0.25, 0.1, 0.1];
  }
  const mitt = wear === 'mittens';
  const t = THICK[wear];
  const V = () => [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const pts = V();
  const idx = V();
  const mid = V();
  const gap = 0.0008;
  const radiusAt = (d: Digit, s: number) => {
    const [r0, r1] = RADIUS[d];
    return r0 + (r1 - r0) * s + t + (mitt && d !== 'thumb' ? 0.004 : 0);
  };
  const touches = (d: Digit, from: number): boolean => {
    rig.root.updateMatrixWorld(true);
    rig.chain(d, pts);
    for (let s = from; s < 3; s++) {
      for (let k = 0; k <= 4; k++) {
        const f = (s + k / 4) / 3;
        const q = new THREE.Vector3().lerpVectors(pts[s], pts[s + 1], k / 4);
        const r = radiusAt(d, f);
        if (sdf(q, proxy) - r < gap) return true;
        if (mitt && d === 'middle') {
          // The mitten shell is as wide as all four fingers.
          for (const o of [-0.017, 0.035]) {
            const q2 = q.clone();
            q2.x += o;
            if (sdf(q2, proxy) - r < gap) return true;
          }
        }
      }
    }
    if (d === 'thumb') {
      // The thumb also stops on the index and middle fingers.
      rig.chain('index', idx);
      rig.chain('middle', mid);
      const lim = radiusAt('thumb', 0.8) + radiusAt('index', 0.6) - 0.001;
      for (let s = Math.max(1, from); s < 3; s++) {
        for (let j = 0; j < 3; j++) {
          if (segDist(pts[s], pts[s + 1], idx[j], idx[j + 1]) < lim) return true;
          if (segDist(pts[s], pts[s + 1], mid[j], mid[j + 1]) < lim) return true;
        }
      }
    }
    return false;
  };
  const close = (d: Digit, dir: 1 | -1, cap: number) => {
    const a = p.f[d];
    const max = FLEX_MAX[d].map((m) => (dir > 0 ? m * cap : -0.35));
    for (let stage = 0; stage < 3; stage++) {
      const start = a.slice();
      for (let c = 0.04; c <= 1.0001; c += 0.04) {
        const prev = a.slice();
        for (let j = stage; j < 3; j++) a[j] = start[j] + (max[j] - start[j]) * c;
        rig.apply(p, mitt);
        if (touches(d, stage)) {
          for (let j = stage; j < 3; j++) a[j] = prev[j];
          break;
        }
      }
    }
    rig.apply(p, mitt);
  };
  rig.apply(p, mitt);
  for (const d of mitt ? (['middle'] as Digit[]) : FINGERS) close(d, 1, fingerCap);
  if (mitt) for (const d of FINGERS) p.f[d] = p.f.middle.slice() as [number, number, number];
  rig.apply(p, mitt);
  close('thumb', thumbDir, 1);
  return p;
}

/* ------------------------------------------------------------------ shading */
interface HandUniforms {
  uSnow: { value: number };
  uFrost: { value: number };
}

/** Glove and mitten fabric: softshell with a pebbled palm patch, stitching and a ribbed gauntlet cuff. */
function fabricMaterial(u: HandUniforms, kind: 'gloves' | 'mittens'): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0x202124, roughness: 0.9, metalness: 0 });
  m.onBeforeCompile = (s) => {
    s.uniforms.uSnow = u.uSnow;
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 color;\nvarying vec3 vRest;\nvarying vec3 vMask;\nvarying float vUp;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRest = position;\nvMask = color.rgb;')
      .replace('#include <defaultnormal_vertex>', '#include <defaultnormal_vertex>\nvUp = normalize(mat3(modelMatrix) * objectNormal).y;');
    s.fragmentShader = s.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uSnow;
varying vec3 vRest;
varying vec3 vMask;
varying float vUp;
float hh(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float vnoise(vec3 p) {
  vec3 i = floor(p); vec3 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hh(i), hh(i + vec3(1,0,0)), f.x), mix(hh(i + vec3(0,1,0)), hh(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hh(i + vec3(0,0,1)), hh(i + vec3(1,0,1)), f.x), mix(hh(i + vec3(0,1,1)), hh(i + vec3(1,1,1)), f.x), f.y), f.z);
}
// Small raised dots over the palm (rubberised grip).
float pebble(vec3 p) {
  vec3 c = floor(p); vec3 f = fract(p) - 0.5;
  return smoothstep(0.42, 0.18, length(f + (vec3(hh(c), hh(c + 7.1), hh(c + 3.3)) - 0.5) * 0.35));
}
vec3 perturbH(vec3 n, float h, float k) {
  vec3 dpx = dFdx(-vViewPosition); vec3 dpy = dFdy(-vViewPosition);
  float dhx = dFdx(h); float dhy = dFdy(h);
  vec3 r1 = cross(dpy, n); vec3 r2 = cross(n, dpx);
  float det = dot(dpx, r1);
  vec3 g = sign(det) * (dhx * r1 + dhy * r2);
  return normalize(abs(det) * n - g * k);
}`,
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
float palmM = smoothstep(0.42, 0.58, vMask.r);
float cuffM = smoothstep(-0.002, 0.004, vRest.z);
float edgeM = smoothstep(0.074, 0.079, vRest.z);
// Softshell: fine twill with slow mottling.
float tw = sin((vRest.x * 0.7 + vRest.z) * 2400.0 + vRest.y * 900.0) * 0.5 + 0.5;
float mott = vnoise(vRest * 160.0);
float fabricH = tw * 0.35 + vnoise(vRest * 900.0) * 0.65;
// Gauntlet: ribbed bands around the wrist, bound edge.
float ang = atan(vRest.y, vRest.x);
float rib = sin(ang * 56.0) * 0.5 + 0.5;
float palmH = pebble(vRest * 520.0);
// Stitching just inside the palm patch edge, and the cuff seam.
float dashes = step(0.45, fract((vRest.x * 1.3 + vRest.y * 0.7 + vRest.z) * 300.0));
float stitch = smoothstep(0.07, 0.0, abs(vMask.r - 0.68)) * dashes;
float seam = smoothstep(0.0014, 0.0, abs(vRest.z - 0.006)) * step(0.4, fract(ang * 18.0));
float gloveH = mix(fabricH * 0.5, palmH, palmM);
gloveH = mix(gloveH, rib, cuffM * (1.0 - edgeM));
vec3 col = vec3(0.022, 0.023, 0.026) * (0.85 + mott * 0.3);
col = mix(col, vec3(0.03, 0.028, 0.027) * (0.9 + palmH * 0.25), palmM);
col = mix(col, vec3(0.017, 0.018, 0.02) * (0.85 + rib * 0.3), cuffM);
col = mix(col, vec3(0.012), edgeM);
col = mix(col, vec3(0.13, 0.13, 0.135), max(stitch, seam) * 0.85);
// Snow caught in the fabric, on the surfaces facing up.
float sn = hh(floor(vRest * 700.0)) * 0.7 + hh(floor(vRest * 180.0)) * 0.3;
float snowCover = smoothstep(sn, sn + 0.1, uSnow * (0.5 + 0.7 * smoothstep(-0.1, 0.8, vUp)));
diffuseColor.rgb = mix(col, vec3(0.86, 0.89, 0.93), snowCover * 0.9);`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = mix(0.86 + fabricH * 0.08, 0.62 + palmH * 0.15, palmM);
roughnessFactor = mix(roughnessFactor, 0.95, cuffM);
roughnessFactor = mix(roughnessFactor, 0.75, snowCover);`,
      )
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = perturbH(normal, gloveH, mix(0.0006, 0.0012, palmM));');
  };
  m.customProgramCacheKey = () => `hand-fabric-${kind}`;
  return m;
}

function skinMaterial(u: HandUniforms): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0xc99a7f, roughness: 0.6 });
  m.onBeforeCompile = (s) => {
    s.uniforms.uFrost = u.uFrost;
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 color;\nvarying vec3 vRest;\nvarying vec3 vMask;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRest = position;\nvMask = color.rgb;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uFrost;\nvarying vec3 vRest;\nvarying vec3 vMask;\nfloat sh(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }')
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
float nailM = smoothstep(0.35, 0.7, vMask.b);
vec3 skin = vec3(0.6, 0.36, 0.26) * (0.94 + sh(floor(vRest * 300.0)) * 0.06);
// Cold: fingers redden, then go pale and waxy.
float red = clamp(uFrost / 60.0, 0.0, 1.0);
float pale = clamp((uFrost - 60.0) / 40.0, 0.0, 1.0);
skin = mix(skin, vec3(0.66, 0.25, 0.22), red * 0.6);
skin = mix(skin, vec3(0.7, 0.62, 0.6), pale * 0.7);
diffuseColor.rgb = mix(skin, vec3(0.72, 0.5, 0.45), nailM);`,
      )
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(0.58, 0.3, nailM);');
  };
  m.customProgramCacheKey = () => 'hand-skin';
  return m;
}

/** Quilted parka sleeve: soft baffles with stitched seams. */
function quiltTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 128;
  const g = c.getContext('2d')!;
  for (let y = 0; y < 128; y += 32) {
    const grd = g.createLinearGradient(0, y, 0, y + 32);
    grd.addColorStop(0, '#b4b4b4');
    grd.addColorStop(0.5, '#f2f2f2');
    grd.addColorStop(1, '#b4b4b4');
    g.fillStyle = grd;
    g.fillRect(0, y, 64, 32);
    g.fillStyle = '#7e7e7e';
    g.fillRect(0, y, 64, 1.5);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(1, 4);
  return t;
}

/** Fleece: soft brushed pile. */
function fleeceTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = '#b8b8b8';
  g.fillRect(0, 0, 128, 128);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 2200; i++) {
    const v = 150 + Math.floor(rnd() * 90);
    g.fillStyle = `rgb(${v},${v},${v})`;
    g.fillRect(rnd() * 128, rnd() * 128, 1.5, 1.5);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(3, 3);
  return t;
}

/** Sleeve from the wrist back past the elbow, ending at the wrist in a cuff over the glove. */
function sleeveGeometry(): THREE.BufferGeometry {
  // (radius, distance back from the wrist): inner lip, cuff band, then the sleeve.
  const prof: [number, number][] = [
    [0.037, 0.05], [0.046, 0.047], [0.051, 0.052], [0.052, 0.064], [0.05, 0.076], [0.053, 0.1], [0.058, 0.16], [0.063, 0.24], [0.068, 0.34], [0.072, 0.5],
  ];
  const geo = new THREE.LatheGeometry(prof.map(([r, z]) => new THREE.Vector2(r, z)), 28);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    // Lathe runs along +Y; turn it to run back along +Z, slightly oval and creased.
    const x = pos.getX(i);
    const along = pos.getY(i);
    const y = pos.getZ(i);
    const wob = 1 + Math.sin(along * 70 + Math.atan2(y, x) * 3) * 0.035 * Math.min(1, (along - 0.05) * 8);
    pos.setXYZ(i, x * 1.2 * wob, y * 0.95 * wob, along);
  }
  geo.computeVertexNormals();
  return geo;
}

/* ------------------------------------------------------------------ the arms */
interface ArmPose {
  /** Wrist position and forearm rotation (viewmodel space). */
  p: THREE.Vector3;
  r: THREE.Euler;
  /** Wrist bend: rotation of the hand about the wrist, in forearm space. */
  w: THREE.Quaternion;
}
/** Direction the forearm points (elbow to wrist) when holding something: in from the lower right. */
const FOREARM = new THREE.Vector3(-0.5, 0.42, -0.76).normalize();
/** Largest wrist bend (radians) before the forearm turns to follow the hand instead. */
const WRIST_MAX = 0.95;

class Arm {
  readonly group = new THREE.Group();
  rig: Rig | null = null;
  readonly anchor = new THREE.Object3D();
  readonly sleeve: THREE.Mesh;
  /** Current joint angles (blended toward the target each frame). */
  cur: HandPose = copyPose(RELAXED);
  presence = 0;
  readonly pos = new THREE.Vector3();
  readonly quat = new THREE.Quaternion();
  readonly wrist = new THREE.Quaternion();

  constructor(readonly side: 1 | -1, sleeveGeo: THREE.BufferGeometry, sleeveMat: THREE.Material) {
    this.group.scale.x = side;
    this.sleeve = new THREE.Mesh(sleeveGeo, sleeveMat);
    this.sleeve.frustumCulled = false;
    this.group.add(this.sleeve);
    this.group.visible = false;
  }

  attach(src: THREE.Object3D, mats: Record<Handwear, THREE.Material>) {
    this.rig = new Rig(src);
    for (const k of Object.keys(mats) as Handwear[]) this.rig.meshes[k].material = mats[k];
    this.group.add(this.rig.root);
    this.rig.hand.add(this.anchor);
  }

  setWear(w: Handwear) {
    if (!this.rig) return;
    for (const k of Object.keys(this.rig.meshes) as Handwear[]) this.rig.meshes[k].visible = k === w;
  }
}

const ACTION_TIME: Record<HandAction, number> = { drink: 1.7, eat: 1.5, map: 0.55, look: 2.2, use: 1.2, ignite: 1.3 };
const damp = (k: number, dt: number) => 1 - Math.exp(-k * dt);
const ease = (x: number) => 1 - Math.pow(1 - Math.max(0, Math.min(1, x)), 3);
const v3 = (a: [number, number, number]) => new THREE.Vector3(...a);

export class Hands {
  /** Grip table (exposed for tuning in automated screenshots). */
  static readonly GRIPS = ITEM_GRIPS;
  /** Viewmodel scene and camera: rendered after the world over a cleared depth buffer. */
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(58, 1, 0.01, 6);
  /** Everything the viewmodel draws; Game shows it only while playing. */
  readonly root = new THREE.Group();
  private right: Arm;
  private left: Arm;
  private src: THREE.Object3D | null = null;
  private solver: Rig | null = null;
  private uni: HandUniforms = { uSnow: { value: 0 }, uFrost: { value: 0 } };
  private mats: Record<Handwear, THREE.Material>;
  private sleeveMats: { fleece: THREE.MeshStandardMaterial; parka: THREE.MeshStandardMaterial };
  private grips = new Map<string, HandPose>();
  private models = new Map<string, THREE.Object3D | null>();
  private loading = new Set<string>();
  private heldId: string | null = null;
  private heldObj: THREE.Object3D | null = null;
  /** Equip and unequip: 0 lowered out of view, 1 in place. */
  private raise = 0;
  /** Eased 0–1 weights for walking and running, so the stride motion blends in and out. */
  private moveK = 0;
  private runK = 0;
  private action: HandAction | null = null;
  private actionT = 0;
  private actionItem: THREE.Object3D | null = null;
  private t = 0;
  private lastWear: Handwear = 'bare';
  private lastParka = false;
  private wear: Handwear = 'bare';
  /** The map, held between both hands (viewmodel space). */
  private mapObj: THREE.Object3D | null = null;
  /** The snowmachine handlebar, drawn with the hands while riding. */
  private bar: THREE.Group;
  // Lights copied from the world.
  private sun = new THREE.DirectionalLight(0xffffff, 1);
  private hemi = new THREE.HemisphereLight(0xffffff, 0x888888, 1);
  private lamps: THREE.PointLight[] = [];
  private worldLamps: THREE.PointLight[] = [];
  private lampScan = 0;
  private lastCamQ = new THREE.Quaternion();
  private look = new THREE.Vector2();

  constructor(private assets: Assets) {
    this.root.name = 'hands';
    this.scene.add(this.camera);
    this.camera.add(this.root);
    this.scene.add(this.sun, this.sun.target, this.hemi);
    for (let i = 0; i < 3; i++) {
      const l = new THREE.PointLight(0xffffff, 0, 10, 2);
      this.lamps.push(l);
      this.scene.add(l);
    }
    this.mats = { gloves: fabricMaterial(this.uni, 'gloves'), mittens: fabricMaterial(this.uni, 'mittens'), bare: skinMaterial(this.uni) };
    this.sleeveMats = {
      fleece: new THREE.MeshStandardMaterial({ color: 0x3a4450, roughness: 0.97, map: fleeceTexture(), side: THREE.DoubleSide }),
      parka: new THREE.MeshStandardMaterial({ color: 0xa8532d, roughness: 0.62, map: quiltTexture(), side: THREE.DoubleSide }),
    };
    const sg = sleeveGeometry();
    this.right = new Arm(1, sg, this.sleeveMats.fleece);
    this.left = new Arm(-1, sg, this.sleeveMats.fleece);
    this.root.add(this.right.group, this.left.group);
    this.bar = this.buildHandlebar();
    this.root.add(this.bar);
    void assets.gltf('hands').then((gl) => {
      if (!gl) return;
      this.src = gl.scene;
      this.right.attach(gl.scene, this.mats);
      this.left.attach(gl.scene, this.mats);
      this.right.setWear(this.wear);
      this.left.setWear(this.wear);
    });
    for (const id of ['water', 'food', 'map', 'flashlight', 'axe', 'flare']) this.model(id);
  }

  get ready() {
    return !!this.src;
  }

  /** Viewmodel field of view (degrees), independent of the world camera. */
  setFov(fov: number) {
    if (this.camera.fov !== fov) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
  }

  setAspect(a: number) {
    this.camera.aspect = a;
    this.camera.updateProjectionMatrix();
  }

  /** True while anything is drawn (the renderer skips the pass otherwise). */
  get drawn() {
    return this.root.visible && (this.right.group.visible || this.left.group.visible);
  }

  /** Start a short action (drinking, eating, raising the map, using an item, looking at the hands). */
  play(a: HandAction) {
    this.action = a;
    this.actionT = 0;
    this.actionItem?.removeFromParent();
    this.actionItem = null;
    if (a === 'map') {
      const m = this.model('map');
      this.mapObj?.removeFromParent();
      this.mapObj = m ? prepareItem(m.clone(true)) : null;
      if (this.mapObj) this.root.add(this.mapObj);
      return;
    }
    const id = a === 'drink' ? 'water' : a === 'eat' ? 'food' : a === 'ignite' ? 'flare' : null;
    const m = id ? this.model(id) : null;
    if (id && m && this.right.rig) {
      this.actionItem = prepareItem(m.clone(true));
      this.right.anchor.add(this.actionItem);
      this.placeOnAnchor(this.actionItem, id);
    }
  }

  get busy() {
    return this.action !== null;
  }

  private model(id: string): THREE.Object3D | null {
    if (this.models.has(id)) return this.models.get(id)!;
    if (!this.loading.has(id)) {
      this.loading.add(id);
      void makeItemModel(id, this.assets).then((o) => this.models.set(id, o));
    }
    return null;
  }

  private solverRig(): Rig {
    if (!this.solver) this.solver = new Rig(this.src!);
    return this.solver;
  }

  /** The grip for an item and handwear, solved once and cached. */
  private gripPose(id: string, wear: Handwear): HandPose {
    const key = `${id}:${wear}`;
    let p = this.grips.get(key);
    if (!p && this.src) {
      p = solveGrip(this.solverRig(), ITEM_GRIPS[id], wear);
      this.grips.set(key, p);
    }
    return p ?? RELAXED;
  }

  /** The grip frame of an item in arm space (the rig's rest pose; the hand bone itself never moves). */
  private gripFrame(id: string): THREE.Matrix4 {
    return proxyFor(ITEM_GRIPS[id]).frame;
  }

  /**
   * Puts an item on the hand-bone anchor: its grip frame (axis, up, at) is
   * lined up with the grip's contact shape, then the per-item spin and slide apply.
   */
  private placeOnAnchor(o: THREE.Object3D, id: string) {
    const g = ITEM_GRIPS[id];
    if (!g || !this.src) return;
    const anchor = this.solverRig().anchorFor(this.gripFrame(id));
    const qModel = quatFromAxes(new THREE.Vector3(...g.axis), new THREE.Vector3(...g.up));
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), g.spin ?? 0).multiply(qModel.invert());
    const at = new THREE.Vector3(...g.at).applyQuaternion(q).negate();
    at.x += g.slide ?? 0;
    const m = new THREE.Matrix4().compose(at, q, new THREE.Vector3(1, 1, 1)).premultiply(anchor);
    m.decompose(o.position, o.quaternion, o.scale);
  }

  private setHeld(id: string | null): boolean {
    if (id === this.heldId) return true;
    const m = id ? this.model(id) : null;
    if (id && !m) return false; // still loading
    this.heldObj?.removeFromParent();
    this.heldObj = null;
    this.heldId = id;
    if (m && id) {
      this.heldObj = prepareItem(m.clone(true));
      this.right.anchor.add(this.heldObj);
      this.placeOnAnchor(this.heldObj, id);
    }
    return true;
  }

  private buildHandlebar(): THREE.Group {
    const g = new THREE.Group();
    const steel = new THREE.MeshStandardMaterial({ color: 0x2b2d30, roughness: 0.4, metalness: 0.7 });
    const rubber = new THREE.MeshStandardMaterial({ color: 0x111214, roughness: 0.85 });
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.5, 12), steel);
    bar.rotation.z = Math.PI / 2;
    g.add(bar);
    for (const s of [-1, 1]) {
      const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.0165, 0.0165, 0.13, 14), rubber);
      grip.rotation.z = Math.PI / 2;
      grip.position.x = s * 0.3;
      g.add(grip);
    }
    g.visible = false;
    return g;
  }

  /**
   * Copies the world's lighting into the viewmodel scene and turns the
   * viewmodel camera with the world camera, so "up" (for snow) and the light
   * directions match the world.
   */
  sync(w: WorldLights, dt: number, indoors: boolean) {
    w.camera.updateMatrixWorld();
    const camQ = w.camera.getWorldQuaternion(new THREE.Quaternion());
    // Turning sway: the hands lag a little behind fast camera turns.
    const dq = this.lastCamQ.clone().invert().multiply(camQ);
    const e = new THREE.Euler().setFromQuaternion(dq, 'YXZ');
    this.lastCamQ.copy(camQ);
    if (dt > 0 && dt < 0.2) {
      this.look.x = THREE.MathUtils.clamp(this.look.x + e.y * 0.6, -0.05, 0.05);
      this.look.y = THREE.MathUtils.clamp(this.look.y + e.x * 0.6, -0.05, 0.05);
    }
    this.look.multiplyScalar(1 - damp(7, dt));
    this.camera.quaternion.copy(camQ);
    this.camera.position.set(0, 0, 0);
    this.camera.updateMatrixWorld();
    const camP = w.camera.getWorldPosition(new THREE.Vector3());
    // Sun and sky; the sun is mostly blocked indoors.
    const sunDir = new THREE.Vector3().subVectors(w.sun.position, w.sun.target.position).normalize();
    this.sun.position.copy(sunDir).multiplyScalar(5);
    this.sun.color.copy(w.sun.color);
    this.sun.intensity = w.sun.intensity * (indoors ? 0.08 : 0.85);
    this.hemi.color.copy(w.hemi.color);
    this.hemi.groundColor.copy(w.hemi.groundColor);
    this.hemi.intensity = w.hemi.intensity * (indoors ? 0.45 : 1);
    this.scene.environment = w.scene.environment;
    this.scene.environmentIntensity = w.scene.environmentIntensity * (indoors ? 0.5 : 1);
    // Nearest lamps and fires light the hands from where they are.
    this.lampScan -= dt;
    if (this.lampScan <= 0) {
      this.lampScan = 1;
      this.worldLamps = [];
      w.scene.traverseVisible((o) => {
        if ((o as THREE.PointLight).isPointLight) this.worldLamps.push(o as THREE.PointLight);
      });
    }
    const scored = this.worldLamps
      .filter((l) => l.intensity > 0)
      .map((l) => {
        const p = l.getWorldPosition(new THREE.Vector3());
        const d2 = p.distanceToSquared(camP);
        return { l, p, s: l.distance && d2 > l.distance * l.distance ? 0 : l.intensity / (1 + d2) };
      })
      .filter((x) => x.s > 0.01)
      .sort((a, b) => b.s - a.s);
    for (let i = 0; i < this.lamps.length; i++) {
      const L = this.lamps[i];
      const src = scored[i];
      if (!src) {
        L.intensity = 0;
        continue;
      }
      L.position.copy(src.p).sub(camP);
      L.color.copy(src.l.color);
      L.intensity = src.l.intensity;
      L.distance = src.l.distance;
      L.decay = src.l.decay;
    }
  }

  update(dt: number, s: HandState) {
    this.t += dt;
    if (!s.visible) {
      this.root.visible = false;
      return;
    }
    this.root.visible = true;
    this.wear = s.handwear;
    if (!this.ready) return;

    // Clothing: sleeves and handwear follow what is worn; putting on gloves, mittens or the parka shows the hands.
    const sleeveMat = s.parka ? this.sleeveMats.parka : this.sleeveMats.fleece;
    this.right.sleeve.material = this.left.sleeve.material = sleeveMat;
    this.right.setWear(s.handwear);
    this.left.setWear(s.handwear);
    if (!this.action && ((s.parka && !this.lastParka) || (s.handwear !== 'bare' && s.handwear !== this.lastWear))) this.play('look');
    this.lastParka = s.parka;
    this.lastWear = s.handwear;
    this.uni.uFrost.value = s.frost;
    // Snow builds up on the fabric in falling snow and melts off by heat or indoors.
    this.uni.uSnow.value = Math.max(0, Math.min(1, this.uni.uSnow.value + dt * (s.snow * 0.025 - (s.heat > 0.1 ? 0.06 : s.snow < 0.01 ? 0.008 : 0))));
    const mitt = s.handwear === 'mittens';

    const riding = s.riding !== null && s.riding !== undefined;
    const want = this.action || riding ? null : s.held && HOLDABLE.has(s.held) ? s.held : null;
    // Equip and unequip: lower the hand, swap the item at the bottom, raise it again.
    if (want !== this.heldId) {
      this.raise = Math.max(0, this.raise - dt / 0.16);
      if (this.raise <= 0 || !this.heldId) {
        if (this.setHeld(want)) this.raise = 0;
      }
    } else if (this.heldId) this.raise = Math.min(1, this.raise + dt / 0.26);

    const sway = s.reducedMotion ? 0.3 : 1;
    this.moveK += ((s.moving && !riding ? 1 : 0) - this.moveK) * damp(5, dt);
    this.runK += ((s.sprinting && !riding ? 1 : 0) - this.runK) * damp(4, dt);
    const cold = Math.max(0, Math.min(1, (45 - s.warmth) / 30));
    const R: ArmPose = { p: new THREE.Vector3(0.24, -0.5, -0.36), r: new THREE.Euler(0.3, 0.3, 1.2), w: new THREE.Quaternion() };
    const L: ArmPose = { p: new THREE.Vector3(-0.24, -0.5, -0.36), r: new THREE.Euler(0.3, -0.3, -1.2), w: new THREE.Quaternion() };
    let rightOn = false;
    let leftOn = false;
    let rp: HandPose = RELAXED;
    let lp: HandPose = RELAXED;
    this.bar.visible = false;

    if (this.heldId && this.heldObj) {
      const g = ITEM_GRIPS[this.heldId];
      const k = ease(this.raise);
      // Lowered out of view and tipped back while equipping; carried lower and
      // pointing a little down while running.
      const run = this.runK;
      let pos = v3(g.p).add(new THREE.Vector3(0.02, -0.26, 0.06).multiplyScalar(1 - k)).add(new THREE.Vector3(-0.01, -0.015, 0.02).multiplyScalar(run));
      let fwd = v3(g.fwd).normalize().add(new THREE.Vector3(0, -0.8, 0).multiplyScalar(1 - k)).add(new THREE.Vector3(-0.1, -0.3, 0).multiplyScalar(run));
      let back = v3(g.back);
      if (this.heldId === 'rifle') {
        // Carried: muzzle a little down and inward (a safe direction). Aimed: the
        // butt in the shoulder and the scope's axis on the line of sight, the
        // eyepiece a hand's width from the eye. Recoil kicks it back and up.
        const a = ease(Math.min(1, s.aim ?? 0));
        const rc = s.recoil ?? 0;
        const shoulder = new THREE.Vector3(0, -(RIFLE.scopeY - RIFLE.grip.y), -0.1 - (-0.16 - RIFLE.grip.x));
        pos = pos.lerp(shoulder, a).add(new THREE.Vector3(0, 0.01, 0.05).multiplyScalar(rc));
        fwd = fwd.lerp(new THREE.Vector3(0, -0.02 - 0.12 * (1 - k), -1), a).normalize().add(new THREE.Vector3(0, 0.25 * rc, 0)).normalize();
        back = back.lerp(new THREE.Vector3(1, 0.05, 0), a);
      }
      if (this.heldId === 'axe' && s.chop != null) {
        // A felling swing: cocked back over the right shoulder, driven across and down
        // into the trunk, a jolt as it bites, then drawn back out.
        const ph = s.chop;
        const cock = { p: v3([0.27, 0.03, -0.34]), f: v3([0.3, 0.6, 0.75]), b: v3([0.85, 0.35, -0.4]) };
        const bite = { p: v3([0.0, -0.2, -0.52]), f: v3([-0.95, 0.02, -0.3]), b: v3([0.05, 0.3, -0.95]) };
        const rest = { p: pos.clone(), f: fwd.clone(), b: back.clone() };
        const mix = (a: typeof rest, c: typeof rest, u: number) => ({ p: a.p.clone().lerp(c.p, u), f: a.f.clone().lerp(c.f, u).normalize(), b: a.b.clone().lerp(c.b, u).normalize() });
        let k: typeof rest;
        if (ph < 0.45) k = mix(rest, cock, ease(ph / 0.45));
        else if (ph < 0.6) {
          const u = (ph - 0.45) / 0.15;
          k = mix(cock, bite, u * u); // accelerating into the cut
        } else if (ph < 0.72) {
          k = mix(bite, bite, 0);
          const j = (1 - (ph - 0.6) / 0.12) * (s.reducedMotion ? 0.002 : 0.008);
          k.p.add(new THREE.Vector3(Math.sin(ph * 400) * j, Math.cos(ph * 330) * j, 0));
        } else k = mix(bite, rest, ease((ph - 0.72) / 0.28));
        pos = k.p;
        fwd = k.f;
        back = k.b;
      }
      this.holdAt(R, this.heldId, pos, fwd, back);
      rp = this.gripPose(this.heldId, s.handwear);
      rightOn = true;
    }
    if (riding) {
      // Both hands on the handlebar grips, buzzing with the engine.
      const v = (s.reducedMotion ? 0.2 : 1) * (0.0015 + (s.riding ?? 0) * 0.003);
      this.bar.visible = true;
      // Placed so the grips cover the snowmachine's own handlebar seen by the world camera.
      this.bar.position.set(Math.sin(this.t * 61) * v, -0.36 + Math.sin(this.t * 47) * v, -0.79);
      rp = lp = this.gripPose('flare', s.handwear); // the same 33 mm grip as the rubber handlebar grips
      // Grip frame: along the bar (outward), the wrist back and below it.
      const z = new THREE.Vector3(0, -0.5, 0.87);
      const q = quatFromAxes(new THREE.Vector3(1, 0, 0), new THREE.Vector3().crossVectors(z, new THREE.Vector3(1, 0, 0)));
      for (const [P, side] of [[R, 1], [L, -1]] as const) {
        const b = this.bar.position;
        this.handTo(P, side, 'flare', new THREE.Matrix4().compose(new THREE.Vector3(0.3 + b.x * side, b.y, b.z), q, new THREE.Vector3(1, 1, 1)));
      }
      rightOn = leftOn = true;
    } else if (s.sprinting) {
      // Running empty-handed: the arms swing below the view, so nothing is shown
      // (pumping fists in view crossed the HUD and looked wrong).
    } else if (s.heat > 0.15 && !s.moving && !this.heldId) {
      // Both hands held out to the heat, palms toward it and fingers open.
      const k = Math.min(1, s.heat * 2);
      for (const [P, side] of [[R, 1], [L, -1]] as const) this.poseHand(P, side, new THREE.Vector3(0.12, -0.1 - (1 - k) * 0.05, -0.4), new THREE.Vector3(-0.1, 0.75, -0.65), new THREE.Vector3(0.05, 0.6, 0.8));
      rp = lp = OPEN;
      rightOn = leftOn = true;
    } else if (cold > 0.55 && !this.heldId) {
      // Very cold: hands drawn in close to the chest, loosely clenched.
      this.poseHand(R, 1, new THREE.Vector3(0.08, -0.15, -0.33), new THREE.Vector3(-0.75, 0.35, -0.55), new THREE.Vector3(0.25, 0.7, 0.65));
      this.poseHand(L, -1, new THREE.Vector3(0.08, -0.16, -0.34), new THREE.Vector3(-0.75, 0.3, -0.55), new THREE.Vector3(0.25, 0.7, 0.65));
      rp = lp = LOOSE_FIST;
      rightOn = leftOn = true;
    }

    // Actions.
    if (this.action) {
      this.actionT += dt;
      const T = ACTION_TIME[this.action];
      const u = Math.min(1, this.actionT / T);
      const env = Math.sin(Math.PI * Math.min(1, u * 1.15)); // up, hold, down
      const k = ease(Math.min(1, u * 4));
      switch (this.action) {
        case 'drink': {
          // Bottle to the mouth and tipped up.
          const g = ITEM_GRIPS.water;
          const pos = v3(g.p).lerp(new THREE.Vector3(0.06, -0.1, -0.3), env);
          pos.y -= (1 - k) * 0.25;
          this.holdAt(R, 'water', pos, v3(g.fwd).lerp(new THREE.Vector3(-0.25, 0.55, 0.8), env), v3(g.back).lerp(new THREE.Vector3(0.9, 0.35, 0.1), env));
          rp = this.gripPose('water', s.handwear);
          rightOn = true;
          break;
        }
        case 'eat': {
          const g = ITEM_GRIPS.food;
          const pos = v3(g.p).lerp(new THREE.Vector3(0.05, -0.1, -0.3), env);
          pos.y -= (1 - k) * 0.25;
          this.holdAt(R, 'food', pos, v3(g.fwd).lerp(new THREE.Vector3(-0.3, 0.5, 0.8), env), v3(g.back).lerp(new THREE.Vector3(0.9, 0.35, 0.1), env));
          rp = this.gripPose('food', s.handwear);
          rightOn = true;
          break;
        }
        case 'ignite': {
          // Hold the flare out and strike the cap with the other hand.
          const g = ITEM_GRIPS.flare;
          const strike = u < 0.5 ? Math.sin(u * 2 * Math.PI) : 0;
          const pos = v3(g.p).add(new THREE.Vector3(-0.04, 0.06 * env - (1 - k) * 0.25, 0));
          this.holdAt(R, 'flare', pos, v3(g.fwd).lerp(new THREE.Vector3(-0.3, 0.9, -0.3), env), v3(g.back));
          this.poseHand(L, -1, new THREE.Vector3(0.08 - strike * 0.06, -0.12 - (1 - k) * 0.2, -0.38), new THREE.Vector3(-0.6, 0.5, -0.6), new THREE.Vector3(0.4, 0.6, 0.6));
          rp = this.gripPose('flare', s.handwear);
          lp = LOOSE_FIST;
          rightOn = leftOn = true;
          break;
        }
        case 'use': {
          // Both hands come together in front of the body to work on something.
          const wr = Math.sin(this.actionT * 9) * 0.12 * env * sway;
          for (const [P, side] of [[R, 1], [L, -1]] as const)
            this.poseHand(P, side, new THREE.Vector3(0.07, -0.12 + env * 0.02 - (1 - k) * 0.25, -0.34), new THREE.Vector3(-0.75, 0.15 + wr * side, -0.65), new THREE.Vector3(0.1, 0.95, 0.25));
          rp = lp = LOOSE_FIST;
          rightOn = leftOn = true;
          break;
        }
        case 'map': {
          if (this.mapObj) {
            this.mapObj.position.set(0, -0.55 + k * 0.42, -0.44);
            this.mapObj.rotation.set(1.15, 0, 0);
            this.mapObj.updateMatrix();
            rp = lp = this.gripPose('map', s.handwear);
            for (const [P, side] of [[R, 1], [L, -1]] as const) {
              // Each hand holds a side edge: fingers behind the sheet, thumb in front (sheet frame: x toward the map centre, y out of the back).
              const T = new THREE.Matrix4().compose(new THREE.Vector3(0.115, 0.003, 0.055), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.35)), new THREE.Vector3(1, 1, 1));
              T.premultiply(this.mapObj.matrix);
              this.handTo(P, side, 'map', T);
            }
            rightOn = leftOn = true;
          }
          break;
        }
        case 'look': {
          // Turn the hands over to look at them: backs, then palms.
          const turn = Math.min(1, Math.max(0, (u - 0.35) * 3));
          const fingers = new THREE.Vector3(-0.2, 0.9, -0.35).normalize();
          for (const [P, side] of [[R, 1], [L, -1]] as const) {
            const back = new THREE.Vector3(0.1, 0.35, 0.93).applyAxisAngle(fingers, -(turn * 2.7 + Math.sin(this.actionT * 3 + side) * 0.1 * env));
            this.poseHand(P, side, new THREE.Vector3(0.12, -0.08 - (1 - k) * 0.3, -0.38), fingers, back);
          }
          rp = lp = u > 0.4 && u < 0.85 ? OPEN : RELAXED;
          rightOn = leftOn = true;
          break;
        }
      }
      if (u >= 1) {
        this.action = null;
        this.actionItem?.removeFromParent();
        this.actionItem = null;
        this.mapObj?.removeFromParent();
        this.mapObj = null;
      }
    }

    // Walking and running: a smooth figure-of-eight with the stride (one dip per
    // step, one side-to-side per stride), larger when running. Turning: the hands lag a little.
    if (!riding && this.action !== 'map' && this.moveK > 0.001) {
      const th = s.phase * 0.5;
      const amp = this.moveK * (1 + this.runK * 1.4) * sway;
      const bx = Math.sin(th) * 0.006 * amp;
      const by = (Math.cos(2 * th) - 1) * 0.0035 * amp;
      const roll = Math.sin(th) * 0.025 * amp;
      for (const P of [R, L]) {
        P.p.x += bx;
        P.p.y += by;
        P.r.z += roll;
      }
    }
    if (!riding && this.action !== 'map') {
      R.p.x -= this.look.x * 0.5 * sway;
      R.p.y += this.look.y * 0.5 * sway;
      L.p.x -= this.look.x * 0.5 * sway;
      L.p.y += this.look.y * 0.5 * sway;
    }

    // Trembling from the cold: small, fast and uneven; stronger the colder you are.
    const tremble = Math.max(0, Math.min(1, (48 - s.warmth) / 33)) * (s.reducedMotion ? 0.35 : 1);
    const jit = (o: number) => (Math.sin(this.t * 37 + o) * 0.6 + Math.sin(this.t * 23 + o * 2.1) * 0.4) * 0.004 * tremble;
    R.p.x += jit(0);
    R.p.y += jit(1.7);
    L.p.x += jit(3.1);
    L.p.y += jit(4.4);
    R.r.z += jit(5.2) * 4;
    L.r.z += jit(6.8) * 4;

    const fast = !!this.action || riding;
    this.drive(this.right, rightOn, R, rp, dt, mitt, fast || this.heldId === 'rifle');
    if (this.heldId === 'rifle' && this.heldObj && !this.action && !riding) {
      // The left hand cradles the fore-end of the rifle where the right hand has it now.
      this.supportRifle(L);
      lp = this.gripPose('rifleSupport', s.handwear);
      leftOn = true;
      this.drive(this.left, leftOn, L, lp, dt, mitt, true);
      this.left.pos.copy(L.p);
      this.left.quat.setFromEuler(L.r);
      this.left.group.position.copy(L.p);
      this.left.group.quaternion.copy(this.left.quat);
      return;
    }
    this.drive(this.left, leftOn, L, lp, dt, mitt, fast);
  }

  /** Moves one arm toward its pose, fades it in or out of view, and blends the fingers. */
  private drive(a: Arm, on: boolean, P: ArmPose, hp: HandPose, dt: number, mitt: boolean, fast: boolean) {
    a.presence = Math.max(0, Math.min(1, a.presence + (on ? dt / 0.22 : -dt / 0.2)));
    if (a.presence <= 0) {
      a.group.visible = false;
      a.cur = copyPose(RELAXED);
      return;
    }
    const k = ease(a.presence);
    const target = P.p.clone();
    target.y -= (1 - k) * 0.3;
    target.z += (1 - k) * 0.05;
    const tq = new THREE.Quaternion().setFromEuler(P.r);
    if (!a.group.visible) {
      // Coming into view: start from below the target.
      a.pos.copy(target);
      a.quat.copy(tq);
      a.wrist.copy(P.w);
    }
    a.group.visible = true;
    const kp = damp(fast ? 18 : 11, dt);
    a.pos.lerp(target, kp);
    a.quat.slerp(tq, kp);
    a.wrist.slerp(P.w, kp);
    a.group.position.copy(a.pos);
    a.group.quaternion.copy(a.quat);
    // Fingers close into the grip just behind the arm.
    const kf = damp(16, dt);
    for (const d of DIGITS) for (let i = 0; i < 3; i++) a.cur.f[d][i] += (hp.f[d][i] - a.cur.f[d][i]) * kf;
    a.cur.opp += (hp.opp - a.cur.opp) * kf;
    a.cur.spread += (hp.spread - a.cur.spread) * kf;
    a.rig?.setWrist(a.wrist);
    a.rig?.apply(a.cur, mitt);
  }

  /** Supporting hand angle about the fore-end (radians), tuned by eye. */
  static rifleSupportTurn = -0.4;

  /** Left-arm pose with its palm under the rifle's fore-end (rifle held in the right hand). */
  private supportRifle(L: ArmPose) {
    const obj = this.heldObj!;
    const parent = this.right.group.parent;
    if (!parent) return;
    // The rifle's frame in viewmodel space (arm groups sit directly in it).
    parent.updateMatrixWorld(true);
    const M = new THREE.Matrix4().copy(parent.matrixWorld).invert().multiply(obj.matrixWorld);
    const q = new THREE.Quaternion();
    const c = new THREE.Vector3();
    M.decompose(c, q, new THREE.Vector3());
    c.copy(RIFLE.forend).applyMatrix4(M);
    const bx = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
    const rt = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
    const phi = Hands.rifleSupportTurn;
    // Thumb toward the muzzle (little finger toward the butt), back of the hand down and out.
    const lx = bx.clone().negate();
    const by = up.clone().multiplyScalar(-Math.cos(phi)).addScaledVector(rt, -Math.sin(phi)).normalize();
    // The left hand is the right hand's mirror image: build the frame in mirrored space.
    const mir = (v: THREE.Vector3) => new THREE.Vector3(-v.x, v.y, v.z);
    const X = mir(lx);
    const Y = mir(by);
    const Z = new THREE.Vector3().crossVectors(X, Y).normalize();
    const T = new THREE.Matrix4().makeBasis(X, Y, Z).setPosition(mir(c));
    this.handTo(L, -1, 'rifleSupport', T);
  }

  /**
   * Places the right hand so the item's grip centre sits at `pos`, the grip
   * leaving the fist on the thumb side along `fwd` exactly, and the back of
   * the hand facing as close to `back` as that allows.
   */
  private holdAt(P: ArmPose, id: string, pos: THREE.Vector3, fwd: THREE.Vector3, back: THREE.Vector3) {
    const g = ITEM_GRIPS[id];
    const frame = this.gripFrame(id);
    const c = new THREE.Vector3().setFromMatrixPosition(frame);
    const thumbSide = g.cat === 'power' || g.cat === 'bottle' || g.cat === 'bar' ? new THREE.Vector3(1, 0, 0).applyQuaternion(new THREE.Quaternion().setFromRotationMatrix(frame)).negate() : new THREE.Vector3(-1, 0, 0);
    const Qh = quatFromAxes(fwd, back).multiply(quatFromAxes(thumbSide, new THREE.Vector3(0, 1, 0)).invert());
    this.place(P, 1, pos, Qh, c);
  }

  /**
   * Places a hand with no item: palm centre at `palm`, fingers pointing along
   * `fingers`, back of the hand toward `back`. Values are for the right hand;
   * the left hand takes their mirror image.
   */
  private poseHand(P: ArmPose, side: 1 | -1, palm: THREE.Vector3, fingers: THREE.Vector3, back: THREE.Vector3) {
    const Qh = quatFromAxes(fingers, back).multiply(quatFromAxes(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 1, 0)).invert());
    this.place(P, side, palm, Qh, new THREE.Vector3(0, -0.01, -0.055));
  }

  /**
   * Hand rotation `Qh` with the rig point `ref` at `pos`: the forearm comes in
   * from the lower right and the wrist bends (within limits) to make up the rest.
   */
  private place(P: ArmPose, side: 1 | -1, pos: THREE.Vector3, Qh: THREE.Quaternion, ref: THREE.Vector3) {
    const wristPos = pos.clone().sub(ref.clone().applyQuaternion(Qh));
    const handDir = new THREE.Vector3(0, 0, -1).applyQuaternion(Qh);
    const ang = handDir.angleTo(FOREARM);
    const dir = ang > WRIST_MAX ? handDir.clone().lerp(FOREARM, WRIST_MAX / ang).normalize() : FOREARM.clone();
    const Qf = new THREE.Quaternion().setFromUnitVectors(handDir, dir).multiply(Qh);
    this.setArm(P, side, wristPos, Qf, Qf.clone().invert().multiply(Qh));
  }

  /** Sets an arm from a right-hand solution; the left hand takes the mirror image. */
  private setArm(P: ArmPose, side: 1 | -1, pos: THREE.Vector3, q: THREE.Quaternion, w: THREE.Quaternion) {
    if (side > 0) {
      P.p.copy(pos);
      P.r.setFromQuaternion(q);
      P.w.copy(w);
      return;
    }
    // Mirroring across x: positions flip x; rotations keep x and flip y and z.
    P.p.set(-pos.x, pos.y, pos.z);
    P.r.setFromQuaternion(new THREE.Quaternion(q.x, -q.y, -q.z, q.w));
    P.w.set(w.x, -w.y, -w.z, w.w);
  }

  /**
   * Places an arm so its grip frame lands on `T`, a frame in viewmodel space
   * given for the right hand. The left hand takes the mirror image of `T`.
   */
  private handTo(P: ArmPose, side: 1 | -1, id: string, T: THREE.Matrix4) {
    const G = T.clone().multiply(this.gripFrame(id).clone().invert());
    const pos = new THREE.Vector3();
    const q = new THREE.Quaternion();
    G.decompose(pos, q, new THREE.Vector3());
    this.setArm(P, side, pos, q, new THREE.Quaternion());
  }
}

/** Item models in the viewmodel: no shadows, nothing culled. */
function prepareItem(o: THREE.Object3D): THREE.Object3D {
  o.traverse((c) => {
    if ((c as THREE.Mesh).isMesh) {
      c.castShadow = false;
      c.receiveShadow = false;
      c.frustumCulled = false;
    }
  });
  return o;
}
