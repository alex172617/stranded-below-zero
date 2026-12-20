/**
 * Hand-built landmark structures: ranger cabin, equipment shed, damaged
 * footbridge, relay tower with equipment hut, research campsite, landing
 * clearing and trail signposts. Each registers colliders and walkable floors.
 *
 * Exposes named anchors so the mission layer can attach interactions without
 * knowing geometry details.
 */
import * as THREE from 'three';
import type { Assets } from '../core/Assets';
import type { CollisionWorld, Platform } from '../physics/Collision';
import type { HeightField } from './Terrain';
import { BRIDGE_Z, SHED_RY, SIGNPOSTS, TRAILS, LANDMARKS, landmark, riverDX, riverHalfWidth, riverLevel, riverSignedDistance, riverX } from './Layout';
import { addWetness } from '../rendering/Shared';
import { signTexture, paperTexture } from '../rendering/ProceduralTextures';
import { Random } from '../core/Random';

type Mats = Record<'planks' | 'deck' | 'roof' | 'metal' | 'dark' | 'concrete' | 'fabric' | 'log' | 'post' | 'cot', THREE.Material>;

/** Local-frame builder: positions are relative to an origin with a Y rotation. */
class Frame {
  readonly group = new THREE.Group();
  constructor(
    readonly ox: number,
    readonly oy: number,
    readonly oz: number,
    readonly ry: number,
    private col: CollisionWorld,
    private ground: (x: number, z: number) => number = () => oy,
  ) {
    this.group.position.set(ox, oy, oz);
    this.group.rotation.y = ry;
  }
  world(lx: number, lz: number): [number, number] {
    const c = Math.cos(this.ry);
    const s = Math.sin(this.ry);
    return [this.ox + lx * c + lz * s, this.oz - lx * s + lz * c];
  }
  /** Ground height at a local point, relative to the frame's origin height. */
  groundAt(lx: number, lz: number): number {
    const [wx, wz] = this.world(lx, lz);
    return this.ground(wx, wz) - this.oy;
  }
  /** Lowest and highest ground (local heights) under a local rectangle, sampled every ~0.5 m. */
  footprint(lx: number, lz: number, hx: number, hz: number): { min: number; max: number } {
    let min = Infinity;
    let max = -Infinity;
    const nx = Math.max(2, Math.ceil((hx * 2) / 0.5));
    const nz = Math.max(2, Math.ceil((hz * 2) / 0.5));
    for (let i = 0; i <= nx; i++) {
      for (let j = 0; j <= nz; j++) {
        const y = this.groundAt(lx - hx + (2 * hx * i) / nx, lz - hz + (2 * hz * j) / nz);
        min = Math.min(min, y);
        max = Math.max(max, y);
      }
    }
    return { min, max };
  }
  /**
   * A solid block from below the lowest ground under its footprint up to
   * `top` (local), so whatever stands on it never shows a gap underneath.
   */
  pier(w: number, d: number, mat: THREE.Material, lx: number, lz: number, top: number, opts: { shadow?: boolean; uvScale?: number; embed?: number } = {}) {
    const bottom = this.footprint(lx, lz, w / 2, d / 2).min - (opts.embed ?? 0.25);
    return this.box(w, Math.max(0.05, top - bottom), d, mat, lx, bottom, lz, { shadow: opts.shadow, uvScale: opts.uvScale });
  }
  box(w: number, h: number, d: number, mat: THREE.Material, lx: number, ly: number, lz: number, opts: { collide?: boolean; rotY?: number; shadow?: boolean; uvScale?: number; name?: string } = {}) {
    const geo = new THREE.BoxGeometry(w, h, d);
    if (opts.uvScale !== undefined) scaleBoxUV(geo, w, h, d, opts.uvScale);
    const m = new THREE.Mesh(geo, mat);
    m.position.set(lx, ly + h / 2, lz);
    if (opts.rotY) m.rotation.y = opts.rotY;
    m.castShadow = opts.shadow ?? true;
    m.receiveShadow = true;
    if (opts.name) m.name = opts.name;
    this.group.add(m);
    if (opts.collide) {
      const [wx, wz] = this.world(lx, lz);
      this.col.addBox(wx, wz, w / 2, d / 2, -(this.ry + (opts.rotY ?? 0)), this.oy + ly, this.oy + ly + h);
    }
    return m;
  }
  floor(lx: number, lz: number, hx: number, hz: number, top: number | ((lx: number, lz: number) => number), tag: string, surface: 'wood' | 'metal' = 'wood'): Platform {
    const [wx, wz] = this.world(lx, lz);
    const t = typeof top === 'number' ? this.oy + top : (a: number, b: number) => this.oy + top(a, b);
    return this.col.addPlatform({ x: wx, z: wz, hx, hz, rot: -this.ry, top: t, tag, surface });
  }
  anchor(name: string, lx: number, ly: number, lz: number): THREE.Object3D {
    const o = new THREE.Object3D();
    o.name = name;
    o.position.set(lx, ly, lz);
    this.group.add(o);
    return o;
  }
}

function scaleBoxUV(geo: THREE.BoxGeometry, w: number, h: number, d: number, k: number) {
  // BoxGeometry faces: +x, -x, +y, -y, +z, -z (4 verts each)
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  const dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) {
    for (let v = 0; v < 4; v++) {
      const i = f * 4 + v;
      uv.setXY(i, uv.getX(i) * dims[f][0] * k, uv.getY(i) * dims[f][1] * k);
    }
  }
}

export class Structures {
  readonly group = new THREE.Group();
  readonly anchors = new Map<string, THREE.Object3D>();
  /** Bridge pieces that fall when the weak span collapses. */
  bridgeWeakPlanks: THREE.Mesh[] = [];
  bridgeWeakPlatform: Platform | null = null;
  bridgeRope: THREE.Object3D | null = null;
  bridgeInfo = { start: new THREE.Vector3(), end: new THREE.Vector3(), weakCenter: new THREE.Vector3(), weakHalf: 1.6, axis: new THREE.Vector3(), deckY: 0 };
  towerBeacon: THREE.Mesh | null = null;
  towerLight: THREE.PointLight | null = null;
  cabinLight: THREE.PointLight | null = null;
  stovePosition = new THREE.Vector3();
  /** Interiors that count as shelter: oriented boxes. */
  shelters: { x: number; z: number; hx: number; hz: number; ry: number; y0: number; y1: number; name: string }[] = [];
  private mats!: Mats;

  constructor(private hf: HeightField, private col: CollisionWorld) {}

  private anchor(f: Frame, name: string, lx: number, ly: number, lz: number) {
    const a = f.anchor(name, lx, ly, lz);
    this.anchors.set(name, a);
    return a;
  }

  async build(assets: Assets) {
    const [planks, deck, roof, metal, log] = await Promise.all([
      assets.material('weathered_planks', 1),
      assets.material('wood_planks_grey', 1),
      assets.material('rusty_metal_sheet', 1, { metalness: 0.5 }),
      assets.material('green_metal_rust', 1, { metalness: 0.7 }),
      assets.material('bark_brown_02', 1, { metalness: 0 }),
    ]);
    for (const m of [planks, deck, log]) {
      m.metalnessMap = null;
      m.metalness = 0;
    }
    for (const m of [planks, deck, roof, metal, log]) addWetness(m, 0.5);
    this.mats = {
      planks, deck, roof, metal, log,
      dark: new THREE.MeshStandardMaterial({ color: 0x2a2622, roughness: 0.85 }),
      concrete: addWetness(new THREE.MeshStandardMaterial({ color: 0x8a8984, roughness: 0.92 }), 0.5),
      fabric: new THREE.MeshStandardMaterial({ color: 0xa8582c, roughness: 0.9, side: THREE.DoubleSide }),
      post: addWetness(new THREE.MeshStandardMaterial({ color: 0x5a4632, roughness: 0.9 }), 0.5),
      cot: new THREE.MeshStandardMaterial({ color: 0x4b5a3e, roughness: 0.95 }),
    };
    await this.cabin(assets);
    await this.shed(assets);
    this.bridge();
    await this.tower(assets);
    await this.camp(assets);
    await this.lz(assets);
    this.signposts();
    this.trailMarkers();
  }

  private groundY(x: number, z: number) {
    return this.hf.height(x, z);
  }

  /* ------------------------------------------------------------------ Cabin */
  private async cabin(assets: Assets) {
    const L = landmark('cabin');
    const cx = L.x;
    const cz = L.z - 4;
    const ry = 0.12;
    const W = 7.2;
    const D = 5.6;
    const H = 2.7;
    const fl = 0.45; // floor height
    const t = 0.16;
    // The floor stands 12 cm above the highest ground under the cabin and porch,
    // so the terrain never shows through it on a slope; the foundation reaches
    // below the lowest ground, so the cabin never stands on air.
    const probe = new Frame(cx, 0, cz, ry, this.col, (x, z) => this.groundY(x, z));
    const under = probe.footprint(0, 0.85, W / 2 + 0.1, (D + 1.9) / 2);
    const f = new Frame(cx, Math.max(this.groundY(cx, cz), under.max - fl + 0.12), cz, ry, this.col, (x, z) => this.groundY(x, z));
    const M = this.mats;
    // foundation & floor
    f.pier(W + 0.2, D + 0.2, M.concrete, 0, 0, fl - 0.07, { shadow: false });
    f.box(W, 0.08, D, M.deck, 0, fl - 0.08, 0, { uvScale: 0.5 });
    f.floor(0, 0, W / 2, D / 2, fl, 'cabin');
    // porch (south, +z) with ramp
    f.box(W, 0.08, 1.8, M.deck, 0, fl - 0.08, D / 2 + 0.9, { uvScale: 0.5 });
    // Skirting under the porch, set in a little from its edge.
    f.pier(W - 0.3, 1.6, M.planks, 0, D / 2 + 0.85, fl - 0.08, { shadow: false, uvScale: 0.45 });
    f.floor(0, D / 2 + 0.9, W / 2, 0.9, fl, 'cabin-porch');
    // A step halfway between the porch and the ground in front of it.
    const stepGround = f.footprint(0, D / 2 + 2.4, 0.8, 0.7).max;
    const stepTop = stepGround + Math.max(0.06, (fl - stepGround) * 0.5);
    f.pier(1.6, 1.4, M.deck, 0, D / 2 + 2.4, stepTop, { uvScale: 0.5 });
    const groundBeyond = f.groundAt(0, D / 2 + 3.2);
    f.floor(0, D / 2 + 2.4, 0.8, 0.7, (_lx, lz) => {
      const k = Math.max(0, Math.min(1, (lz + 0.7) / 1.4));
      return fl - 0.04 + (Math.max(groundBeyond, stepGround) + 0.03 - (fl - 0.04)) * k;
    }, 'cabin-step');
    for (const px of [-W / 2 + 0.15, W / 2 - 0.15]) f.box(0.16, H + 0.2, 0.16, M.post, px, fl, D / 2 + 1.7, { collide: true });
    // walls: north, east, west full; south with door gap; windows on east/west
    const wall = (w: number, h: number, d: number, lx: number, ly: number, lz: number) => f.box(w, h, d, M.planks, lx, ly, lz, { collide: true, uvScale: 0.45 });
    wall(W, H, t, 0, fl, -D / 2 + t / 2); // north
    // east wall with window (gap 1.2 wide, 0.9..1.9 high)
    const winZ = 0.4;
    wall(t, H, (D / 2 - 0.6 + winZ) , W / 2 - t / 2, fl, -D / 2 + (D / 2 - 0.6 + winZ) / 2);
    wall(t, H, D / 2 - 0.6 - winZ, W / 2 - t / 2, fl, D / 2 - (D / 2 - 0.6 - winZ) / 2);
    wall(t, 0.9, 1.2, W / 2 - t / 2, fl, winZ);
    wall(t, H - 1.9, 1.2, W / 2 - t / 2, fl + 1.9, winZ);
    // west wall with window
    wall(t, H, (D / 2 - 0.6), -W / 2 + t / 2, fl, -D / 2 + (D / 2 - 0.6) / 2);
    wall(t, H, D / 2 - 0.6, -W / 2 + t / 2, fl, D / 2 - (D / 2 - 0.6) / 2);
    wall(t, 0.9, 1.2, -W / 2 + t / 2, fl, 0);
    wall(t, H - 1.9, 1.2, -W / 2 + t / 2, fl + 1.9, 0);
    // south wall with door (1.1 wide)
    const side = (W - 1.1) / 2;
    wall(side, H, t, -W / 2 + side / 2, fl, D / 2 - t / 2);
    wall(side, H, t, W / 2 - side / 2, fl, D / 2 - t / 2);
    wall(1.1, H - 2.1, t, 0, fl + 2.1, D / 2 - t / 2);
    // open door leaf
    const door = f.box(1.0, 2.05, 0.06, M.planks, 0, fl, 0, { uvScale: 0.45 });
    door.position.set(0.55 + 0.03, fl + 1.025, D / 2 + 0.5);
    door.rotation.y = Math.PI / 2.4;
    // window glass (dirty)
    const glass = new THREE.MeshStandardMaterial({ color: 0x9aa7a5, roughness: 0.1, transparent: true, opacity: 0.25 });
    for (const sx of [-1, 1]) {
      const g = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 1.0), glass);
      g.position.set(sx * (W / 2 - t / 2), fl + 1.4, sx > 0 ? winZ : 0);
      g.rotation.y = Math.PI / 2;
      f.group.add(g);
    }
    // gable roof
    const rise = 1.5;
    const slopeLen = Math.hypot(D / 2 + 0.7, rise);
    const ang = Math.atan2(rise, D / 2 + 0.7);
    for (const s of [-1, 1]) {
      const r = new THREE.Mesh(new THREE.BoxGeometry(W + 0.9, 0.06, slopeLen), M.roof);
      scaleBoxUV(r.geometry as THREE.BoxGeometry, W + 0.9, 0.06, slopeLen, 0.5);
      r.position.set(0, fl + H + rise / 2, (s * (D / 2 + 0.7)) / 2);
      r.rotation.x = s * ang;
      r.castShadow = true;
      r.receiveShadow = true;
      f.group.add(r);
    }
    // gables
    for (const s of [-1, 1]) {
      const shape = new THREE.Shape();
      shape.moveTo(-D / 2, 0);
      shape.lineTo(D / 2, 0);
      shape.lineTo(0, rise);
      shape.closePath();
      const g = new THREE.Mesh(new THREE.ShapeGeometry(shape), M.planks);
      g.rotation.y = Math.PI / 2;
      g.position.set(s * (W / 2 - 0.02), fl + H, 0);
      (g.material as THREE.Material).side = THREE.DoubleSide;
      g.castShadow = true;
      f.group.add(g);
    }
    // porch roof
    const pr = new THREE.Mesh(new THREE.BoxGeometry(W + 0.4, 0.05, 2.0), M.roof);
    pr.position.set(0, fl + H + 0.05, D / 2 + 1.0);
    pr.rotation.x = 0.12;
    pr.castShadow = true;
    f.group.add(pr);
    this.shelters.push({ x: cx, z: cz, hx: W / 2, hz: D / 2, ry, y0: f.oy, y1: f.oy + 4, name: 'cabin' });

    // Interior
    const [table, stove, crate] = await Promise.all([assets.gltf('WoodenTable_01'), assets.gltf('barrel_stove'), assets.gltf('wooden_crate_02')]);
    const place = (obj: THREE.Object3D | undefined, size: number, lx: number, ly: number, lz: number, rot = 0, axis: 'x' | 'y' | 'max' = 'max') => {
      if (!obj) return null;
      const o = obj.clone(true);
      const b = new THREE.Box3().setFromObject(o);
      const sz = b.getSize(new THREE.Vector3());
      const k = size / (axis === 'max' ? Math.max(sz.x, sz.z) : axis === 'x' ? sz.x : sz.y);
      o.scale.setScalar(k);
      const b2 = new THREE.Box3().setFromObject(o);
      o.position.set(lx - (b2.min.x + b2.max.x) / 2, ly - b2.min.y, lz - (b2.min.z + b2.max.z) / 2);
      o.rotation.y = rot;
      o.traverse((c) => {
        const m = c as THREE.Mesh;
        if (m.isMesh) {
          m.castShadow = true;
          m.receiveShadow = true;
        }
      });
      f.group.add(o);
      return o;
    };
    const tbl = place(table?.scene, 1.7, -1.6, fl, -1.6);
    // The scanned table is low (0.55 m tall at 1.8 m long); stretch it to desk height.
    const tableTop = fl + 0.76;
    if (tbl) tbl.scale.y *= 0.76 / (0.549 * (1.7 / 1.8));
    // collision for table
    {
      const [wx, wz] = f.world(-1.6, -1.6);
      this.col.addBox(wx, wz, 0.9, 0.5, -ry, f.oy + fl, f.oy + fl + 0.8);
    }
    place(stove?.scene, 0.75, 2.6, fl, -1.8, 0, 'max');
    {
      const [wx, wz] = f.world(2.6, -1.8);
      this.col.addCircle(wx, wz, 0.45, f.oy, f.oy + 2);
      this.stovePosition.set(wx, f.oy + fl + 0.6, wz);
      // chimney pipe
      const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, H + rise, 10), M.dark);
      pipe.position.set(2.6, fl + 0.9 + (H + rise) / 2, -1.8);
      f.group.add(pipe);
      // ember glow
      const glow = new THREE.PointLight(0xff8a3a, 6, 7, 2);
      glow.position.set(2.6, fl + 0.5, -1.4);
      f.group.add(glow);
      this.cabinLight = glow;
    }
    place(crate?.scene, 0.8, -2.8, fl, 1.6, 0.3);
    {
      const [wx, wz] = f.world(-2.8, 1.6);
      this.col.addCircle(wx, wz, 0.5, f.oy, f.oy + 1.2);
    }
    // Bunk in the south-east corner, head against the south wall: modelled in Blender
    // (scripts/blender/props.py; head at -z in the model, so it is turned around).
    {
      const bx = 2.92;
      const bz = 1.6;
      const bunk = await assets.gltf('bunk');
      const o = bunk?.scene.getObjectByName('bunk')?.clone(true);
      if (o) {
        o.position.set(bx, fl, bz);
        o.rotation.y = Math.PI;
        o.traverse((c) => ((c as THREE.Mesh).isMesh ? ((c.castShadow = true), (c.receiveShadow = true)) : null));
        f.group.add(o);
        const [wx, wz] = f.world(bx, bz);
        this.col.addBox(wx, wz, 0.5, 1.03, -ry, f.oy + fl, f.oy + fl + 0.55);
      } else f.box(0.9, 0.45, 2.0, M.cot, bx, fl, bz, { collide: true });
      // Where you lie down (the model's sleep_point, turned with it).
      this.anchor(f, 'cabin-bunk', bx, fl + 0.6, bz + 0.35);
    }
    // shelves on north wall
    f.box(2.2, 0.04, 0.35, M.deck, 0.6, fl + 1.3, -D / 2 + 0.35);
    f.box(2.2, 0.04, 0.35, M.deck, 0.6, fl + 1.75, -D / 2 + 0.35);
    // radio log on wall
    const log = new THREE.Mesh(
      new THREE.PlaneGeometry(0.6, 0.45),
      new THREE.MeshStandardMaterial({ map: paperTexture(['Relay Tower 3: east ridge, NE of', 'the footbridge. Emergency relay', 'is on CHANNEL 4.', 'Spare 30A fuse in shelf box.', '— J. Okafor, station tech'], 512, 384, 'STATION NOTES'), roughness: 0.9 }),
    );
    log.position.set(-0.9, fl + 1.5, -D / 2 + t + 0.01);
    f.group.add(log);

    this.anchor(f, 'cabin-radio', -1.9, tableTop, -1.75);
    const radio = await assets.gltf('vintage_radio_transceiver');
    if (radio) {
      const o = radio.scene.clone(true);
      const b = new THREE.Box3().setFromObject(o);
      const sz = b.getSize(new THREE.Vector3());
      o.scale.setScalar(0.42 / Math.max(sz.x, sz.z));
      const b2 = new THREE.Box3().setFromObject(o);
      o.position.set(-1.9 - (b2.min.x + b2.max.x) / 2, tableTop - b2.min.y, -1.75 - (b2.min.z + b2.max.z) / 2);
      o.rotation.y = 0.15;
      o.traverse((c) => ((c as THREE.Mesh).isMesh ? ((c.castShadow = true), (c.receiveShadow = true)) : null));
      f.group.add(o);
    }
    this.anchor(f, 'cabin-map', -1.15, tableTop, -1.5);
    this.anchor(f, 'cabin-notes', -0.9, fl + 1.5, -D / 2 + t + 0.05);
    this.anchor(f, 'cabin-fuse', 0.2, fl + 1.34, -D / 2 + 0.35);
    this.anchor(f, 'cabin-tablets', 1.2, fl + 1.34, -D / 2 + 0.35);
    this.anchor(f, 'cabin-food', 1.0, fl + 1.79, -D / 2 + 0.35);
    this.anchor(f, 'cabin-stove', 2.6, fl + 0.6, -1.8);
    this.anchor(f, 'cabin-door', 0, fl + 1.2, D / 2 + 1.0);
    this.anchor(f, 'cabin-blanket', -2.8, fl + 0.82, 1.6);
    // Gun rack on the west wall above the crate: a board with two pegs. The
    // rifle (world/ItemModels.ts, muzzle toward the north wall) lies on them:
    // the wrist of the stock on the south peg, the fore-end on the north one.
    {
      const wallX = -W / 2 + t;
      const y0 = fl + 1.5; // the rifle model's origin
      f.box(0.025, 0.14, 0.75, M.deck, wallX + 0.0125, fl + 1.43, 1.6);
      f.box(0.1, 0.025, 0.03, M.post, wallX + 0.075, y0 + 0.042 - 0.025, 1.6 + 0.22);
      f.box(0.1, 0.025, 0.03, M.post, wallX + 0.075, y0 + 0.036 - 0.025, 1.6 - 0.18);
      this.anchor(f, 'cabin-rifle', wallX + 0.025 + 0.026, y0, 1.6);
    }
    this.group.add(f.group);
  }

  /* ------------------------------------------------------------------- Shed */
  private async shed(assets: Assets) {
    const L = landmark('shed');
    const RY = SHED_RY; // open front toward the River Trail
    const W = 4.2;
    const D = 3.0;
    const H = 2.4;
    // The slab's top is just above the highest ground under it; it reaches below the lowest.
    const under = new Frame(L.x, 0, L.z, RY, this.col, (x, z) => this.groundY(x, z)).footprint(0, 0, W / 2, D / 2);
    const f = new Frame(L.x, Math.max(this.groundY(L.x, L.z), under.max), L.z, RY, this.col, (x, z) => this.groundY(x, z));
    const M = this.mats;
    f.pier(W, D, M.concrete, 0, 0, 0.02, { shadow: false });
    f.floor(0, 0, W / 2, D / 2, 0.02, 'shed');
    f.box(W, H, 0.1, M.planks, 0, 0, -D / 2, { collide: true, uvScale: 0.45 });
    f.box(0.1, H, D, M.planks, -W / 2, 0, 0, { collide: true, uvScale: 0.45 });
    f.box(0.1, H, D, M.planks, W / 2, 0, 0, { collide: true, uvScale: 0.45 });
    const roof = f.box(W + 0.5, 0.05, D + 0.8, M.roof, 0, H, 0.2, { uvScale: 0.5 });
    roof.rotation.x = -0.1;
    // workbench
    f.box(3.2, 0.06, 0.8, M.deck, 0, 0.9, -D / 2 + 0.5, { collide: false });
    f.box(0.08, 0.9, 0.08, M.dark, -1.5, 0, -D / 2 + 0.2, { collide: false });
    f.box(0.08, 0.9, 0.08, M.dark, 1.5, 0, -D / 2 + 0.2, { collide: false });
    {
      const [wx, wz] = f.world(0, -D / 2 + 0.5);
      this.col.addBox(wx, wz, 1.6, 0.4, -f.ry, f.oy, f.oy + 0.95);
    }
    const gen = await assets.gltf('portable_generator');
    if (gen) {
      const o = gen.scene.clone(true);
      const b = new THREE.Box3().setFromObject(o);
      const k = 0.7 / Math.max(b.getSize(new THREE.Vector3()).x, b.getSize(new THREE.Vector3()).z);
      o.scale.setScalar(k);
      const b2 = new THREE.Box3().setFromObject(o);
      o.position.set(-1.5 - (b2.min.x + b2.max.x) / 2, -b2.min.y, 0.6 - (b2.min.z + b2.max.z) / 2);
      o.traverse((c) => ((c as THREE.Mesh).castShadow = true));
      f.group.add(o);
      const [wx, wz] = f.world(-1.5, 0.6);
      this.col.addCircle(wx, wz, 0.45, f.oy, f.oy + 1);
    }
    this.anchor(f, 'shed-rope', -0.9, 0.96, -D / 2 + 0.5);
    this.anchor(f, 'shed-battery', 0.3, 0.96, -D / 2 + 0.5);
    this.anchor(f, 'shed-flare', 1.1, 0.96, -D / 2 + 0.5);
    this.shelters.push({ x: L.x, z: L.z, hx: W / 2, hz: D / 2, ry: RY, y0: f.oy, y1: f.oy + 3, name: 'shed' });
    this.group.add(f.group);
  }

  /* ----------------------------------------------------------------- Bridge */
  private bridge() {
    const z0 = BRIDGE_Z;
    const x0 = riverX(z0);
    // Bridge axis perpendicular to the flow direction (dx/dz, 1)
    const slope = riverDX(z0);
    const flowAng = Math.atan2(slope, 1); // angle of flow from +z toward +x
    const ry = flowAng; // three.js yaw: local +x maps to (cos ry, -sin ry), perpendicular to the flow
    const half = riverHalfWidth(z0) + 4.5;
    const level = riverLevel(z0);
    const f = new Frame(x0, 0, z0, ry, this.col, (x, z) => this.groundY(x, z));
    const [ax, az] = f.world(-half, 0);
    const [bx, bz] = f.world(half, 0);
    const ya = this.groundY(ax, az);
    const yb = this.groundY(bx, bz);
    const deckY = Math.max(level + 2.0, Math.min(ya, yb) + 0.3);
    const M = this.mats;
    // Abutments: ramp from ground to deck at each end
    const rampLen = 4;
    const total = half + rampLen;
    // Highest ground across the deck's width at a point along the bridge.
    const bankAt = (lx: number) => Math.max(f.groundAt(lx, -1), f.groundAt(lx, 0), f.groundAt(lx, 1));
    // Ramp down from the deck to the banks; where a bank rises above the ramp
    // (the ravine is V-shaped), the walkway follows the ground instead.
    const rampAt = (lx: number) => {
      if (lx < -half) return ya + (deckY - ya) * Math.max(0, Math.min(1, (lx + total) / rampLen)) + 0.02;
      if (lx > half) return yb + (deckY - yb) * Math.max(0, Math.min(1, (total - lx) / rampLen)) + 0.02;
      return deckY;
    };
    const topAt = (lx: number) => (Math.abs(lx) > half ? Math.max(rampAt(lx), bankAt(lx) + 0.02) : deckY);
    // Main log beams
    for (const s of [-0.75, 0.75]) {
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.24, half * 2 + 3, 10), M.log);
      beam.rotation.z = Math.PI / 2;
      beam.position.set(0, deckY - 0.3, s);
      beam.castShadow = true;
      beam.receiveShadow = true;
      f.group.add(beam);
    }
    // Planks
    const weakCenter = -0.6;
    const weakHalf = 1.6;
    const r = new Random(4242);
    for (let lx = -total + 0.15; lx < total; lx += 0.32) {
      // Approach planks end where the bank meets them: none buried in the hillside.
      if (Math.abs(lx) > half && bankAt(lx) > rampAt(lx) - 0.04) continue;
      const y = topAt(lx);
      const inWeak = Math.abs(lx - weakCenter) < weakHalf;
      if (inWeak && r.chance(0.35)) continue; // missing planks
      const p = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.07, 2.0), M.deck);
      scaleBoxUV(p.geometry as THREE.BoxGeometry, 0.28, 0.07, 2.0, 0.6);
      p.position.set(lx, y - 0.035, r.range(-0.04, 0.04));
      p.rotation.y = r.range(-0.03, 0.03);
      if (inWeak) {
        p.rotation.x = r.range(-0.18, 0.18);
        p.position.y -= r.range(0, 0.06);
        p.scale.z = r.range(0.55, 1);
        this.bridgeWeakPlanks.push(p);
      }
      if (Math.abs(lx) > half) {
        const ang = Math.atan2(rampAt(lx + 0.1) - rampAt(lx - 0.1), 0.2);
        p.rotation.z = ang;
      }
      p.castShadow = true;
      p.receiveShadow = true;
      f.group.add(p);
    }
    // Railings with posts; one side broken in the weak section
    for (const s of [-1, 1]) {
      for (let lx = -half; lx <= half + 0.01; lx += 2.2) {
        if (s > 0 && Math.abs(lx - weakCenter) < weakHalf) continue;
        f.box(0.12, 1.1, 0.12, M.post, lx, deckY - 0.05, s * 1.0);
      }
      const rail = new THREE.Mesh(new THREE.BoxGeometry(half * 2, 0.08, 0.08), M.post);
      rail.position.set(0, deckY + 1.0, s * 1.0);
      if (s > 0) {
        rail.scale.x = 0.42;
        rail.position.x = -half + half * 0.42;
        const broken = new THREE.Mesh(new THREE.BoxGeometry(half * 0.8, 0.08, 0.08), M.post);
        broken.position.set(half * 0.55, deckY + 0.55, 1.1);
        broken.rotation.z = -0.5;
        f.group.add(broken);
      }
      rail.castShadow = true;
      f.group.add(rail);
    }
    // Walkable platforms: solid sections + weak span (disabled when it collapses)
    const solidA = (-total + (weakCenter - weakHalf)) / 2;
    const solidAHalf = (weakCenter - weakHalf + total) / 2;
    const solidB = (weakCenter + weakHalf + total) / 2;
    const solidBHalf = (total - (weakCenter + weakHalf)) / 2;
    f.floor(solidA, 0, solidAHalf, 1.0, (lx) => topAt(lx + solidA), 'bridge');
    f.floor(solidB, 0, solidBHalf, 1.0, (lx) => topAt(lx + solidB), 'bridge');
    this.bridgeWeakPlatform = f.floor(weakCenter, 0, weakHalf, 1.0, deckY, 'bridge-weak');
    // Side rails as colliders so the player can't walk off the deck sideways
    for (const s of [-1, 1]) {
      const [wx, wz] = f.world(0, s * 1.12);
      this.col.addBox(wx, wz, half, 0.08, -ry, deckY - 0.2, deckY + 1.2, 'bridge-rail');
    }
    // Warning sign at west end
    const signMat = new THREE.MeshStandardMaterial({ map: signTexture('CAUTION — BRIDGE DAMAGED'), roughness: 0.8 });
    const sign = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.25, 0.04), [M.post, M.post, M.post, M.post, signMat, M.post]);
    const signY = f.groundAt(-half - rampLen - 0.6, -1.6);
    sign.position.set(-half - rampLen - 0.6, signY + 1.25, -1.6);
    sign.rotation.y = Math.PI / 2;
    f.group.add(sign);
    f.box(0.1, 1.45, 0.1, M.post, -half - rampLen - 0.6, signY - 0.25, -1.6);
    this.anchor(f, 'bridge-sign', -half - rampLen - 0.6, signY + 1.2, -1.6);
    this.anchor(f, 'bridge-anchor', -half + 0.2, deckY + 0.6, -1.0);
    // Rope handline (hidden until rigged)
    const ropeCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-half, deckY + 1.05, -1.02),
      new THREE.Vector3(0, deckY + 0.9, -1.02),
      new THREE.Vector3(half, deckY + 1.05, -1.02),
    ]);
    const rope = new THREE.Mesh(new THREE.TubeGeometry(ropeCurve, 24, 0.025, 6), new THREE.MeshStandardMaterial({ color: 0xb5651d, roughness: 0.85 }));
    rope.visible = false;
    f.group.add(rope);
    this.bridgeRope = rope;

    const wc = f.world(weakCenter, 0);
    this.bridgeInfo.weakCenter.set(wc[0], deckY, wc[1]);
    this.bridgeInfo.weakHalf = weakHalf;
    this.bridgeInfo.start.set(ax, ya, az);
    this.bridgeInfo.end.set(bx, yb, bz);
    this.bridgeInfo.axis.set(bx - ax, 0, bz - az).normalize();
    this.bridgeInfo.deckY = deckY;
    this.group.add(f.group);
  }

  /** Animates the weak planks falling (called by the mission). */
  collapseBridge() {
    if (this.bridgeWeakPlatform) this.bridgeWeakPlatform.enabled = false;
    const planks = this.bridgeWeakPlanks;
    const t0 = performance.now();
    const vel = planks.map(() => new THREE.Vector3((Math.random() - 0.5) * 0.6, -0.5 - Math.random(), (Math.random() - 0.5) * 0.6));
    const spin = planks.map(() => new THREE.Vector3(Math.random() * 3, Math.random(), Math.random() * 3));
    const tick = () => {
      const t = (performance.now() - t0) / 1000;
      planks.forEach((p, i) => {
        vel[i].y -= 9.8 * 0.016;
        p.position.addScaledVector(vel[i], 0.016);
        p.rotation.x += spin[i].x * 0.016;
        p.rotation.z += spin[i].z * 0.016;
      });
      if (t < 2.5) requestAnimationFrame(tick);
      else planks.forEach((p) => (p.visible = false));
    };
    tick();
  }

  /* ------------------------------------------------------------------ Tower */
  private async tower(assets: Assets) {
    const L = landmark('tower');
    const gy = this.groundY(L.x, L.z);
    const f = new Frame(L.x, gy, L.z, 0.5, this.col, (x, z) => this.groundY(x, z));
    const M = this.mats;
    const Ht = 24;
    const baseHalf = 2.4;
    const topHalf = 0.6;
    const legAt = (h: number) => baseHalf + (topHalf - baseHalf) * (h / Ht);
    const strut = (a: THREE.Vector3, b: THREE.Vector3, r: number) => {
      const len = a.distanceTo(b);
      const m = new THREE.Mesh(new THREE.BoxGeometry(r, len, r), M.metal);
      m.position.copy(a).add(b).multiplyScalar(0.5);
      m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
      m.castShadow = true;
      f.group.add(m);
    };
    const corners = [[1, 1], [1, -1], [-1, -1], [-1, 1]];
    let footMax = 0;
    for (const [sx, sz] of corners) {
      // Concrete footing standing 15 cm proud of the ground at its own corner; the leg starts on it.
      const footTop = f.footprint(sx * baseHalf, sz * baseHalf, 0.3, 0.3).max + 0.15;
      footMax = Math.max(footMax, footTop);
      f.pier(0.6, 0.6, M.concrete, sx * baseHalf, sz * baseHalf, footTop, { embed: 0.3 });
      strut(new THREE.Vector3(sx * baseHalf, footTop - 0.05, sz * baseHalf), new THREE.Vector3(sx * topHalf, Ht, sz * topHalf), 0.14);
      const [wx, wz] = f.world(sx * (baseHalf - 0.1), sz * (baseHalf - 0.1));
      this.col.addCircle(wx, wz, 0.2, gy - 1, gy + 3);
    }
    // Bracing in eight bays, the lowest ring clear of the highest footing (none of it in the ground).
    const h0 = footMax + 0.35;
    const bay = (Ht - h0) / 8;
    for (let k = 0; k < 8; k++) {
      const h = h0 + k * bay;
      const a = legAt(h);
      const b = legAt(h + bay);
      for (let i = 0; i < 4; i++) {
        const [x1, z1] = corners[i];
        const [x2, z2] = corners[(i + 1) % 4];
        strut(new THREE.Vector3(x1 * a, h, z1 * a), new THREE.Vector3(x2 * a, h, z2 * a), 0.07);
        strut(new THREE.Vector3(x1 * a, h, z1 * a), new THREE.Vector3(x2 * b, h + bay, z2 * b), 0.05);
        strut(new THREE.Vector3(x2 * a, h, z2 * a), new THREE.Vector3(x1 * b, h + bay, z1 * b), 0.05);
      }
    }
    // Top platform: ties the legs together and carries the mast.
    f.box(topHalf * 2 + 0.3, 0.1, topHalf * 2 + 0.3, M.metal, 0, Ht - 0.1, 0);
    // mast, antennas, dish
    strut(new THREE.Vector3(0, Ht - 1, 0), new THREE.Vector3(0, Ht + 6, 0), 0.1);
    for (let i = 0; i < 3; i++) {
      const panel = new THREE.Mesh(new THREE.BoxGeometry(0.35, 1.6, 0.12), new THREE.MeshStandardMaterial({ color: 0xcfcfc8, roughness: 0.6 }));
      const a = (i / 3) * Math.PI * 2;
      panel.position.set(Math.cos(a) * 0.75, Ht - 2, Math.sin(a) * 0.75);
      panel.rotation.y = -a;
      f.group.add(panel);
    }
    const dish = new THREE.Mesh(new THREE.SphereGeometry(0.7, 20, 10, 0, Math.PI * 2, 0, Math.PI / 3.2), new THREE.MeshStandardMaterial({ color: 0xdedbd2, roughness: 0.5, side: THREE.DoubleSide }));
    dish.position.set(0.7, Ht - 5, 0.7);
    dish.rotation.set(-Math.PI / 2 + 0.2, 0, -0.8);
    f.group.add(dish);
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 8), new THREE.MeshStandardMaterial({ color: 0x400808, emissive: 0xff2a1a, emissiveIntensity: 0 }));
    beacon.position.set(0, Ht + 6.12, 0); // on the mast top
    f.group.add(beacon);
    this.towerBeacon = beacon;
    const bl = new THREE.PointLight(0xff3020, 0, 60, 2);
    bl.position.copy(beacon.position);
    f.group.add(bl);
    this.towerLight = bl;

    // Equipment hut beside the tower
    const hx = 5.2;
    const hz = 0;
    const HW = 3.0;
    const HD = 2.4;
    const HH = 2.4;
    // The hut has its own slab: its top just above the highest ground under it.
    const hy = f.footprint(hx, hz, (HW + 0.3) / 2, (HD + 0.3) / 2).max;
    f.pier(HW + 0.3, HD + 0.3, M.concrete, hx, hz, hy + 0.05, { shadow: false });
    f.floor(hx, hz, HW / 2, HD / 2, hy + 0.05, 'hut', 'metal');
    f.box(HW, HH, 0.12, M.metal, hx, hy, hz - HD / 2, { collide: true, uvScale: 0.5 });
    f.box(0.12, HH, HD, M.metal, hx + HW / 2, hy, hz, { collide: true, uvScale: 0.5 });
    f.box(0.12, HH, HD, M.metal, hx - HW / 2, hy, hz, { collide: true, uvScale: 0.5 });
    const sideW = (HW - 1.0) / 2;
    f.box(sideW, HH, 0.12, M.metal, hx - HW / 2 + sideW / 2, hy, hz + HD / 2, { collide: true, uvScale: 0.5 });
    f.box(sideW, HH, 0.12, M.metal, hx + HW / 2 - sideW / 2, hy, hz + HD / 2, { collide: true, uvScale: 0.5 });
    f.box(1.0, HH - 2.05, 0.12, M.metal, hx, hy + 2.05, hz + HD / 2, { uvScale: 0.5 });
    f.box(HW + 0.4, 0.08, HD + 0.4, M.roof, hx, hy + HH, hz, { uvScale: 0.5 });
    // control panel inside on back wall
    const panelMat = new THREE.MeshStandardMaterial({ color: 0x3b4a3f, roughness: 0.5, metalness: 0.4 });
    f.box(1.4, 1.1, 0.25, panelMat, hx, hy + 0.8, hz - HD / 2 + 0.185);
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.28), new THREE.MeshStandardMaterial({ color: 0x0a120c, emissive: 0x0d2a14, emissiveIntensity: 0, roughness: 0.2 }));
    screen.position.set(hx - 0.3, hy + 1.55, hz - HD / 2 + 0.315);
    screen.name = 'tower-screen';
    f.group.add(screen);
    this.anchor(f, 'tower-panel', hx, hy + 1.4, hz - HD / 2 + 0.4);
    this.shelters.push({ x: f.world(hx, hz)[0], z: f.world(hx, hz)[1], hx: HW / 2, hz: HD / 2, ry: 0.5, y0: gy + hy, y1: gy + hy + 3, name: 'hut' });
    const radio = await assets.gltf('vintage_radio_transceiver');
    if (radio) {
      const o = radio.scene.clone(true);
      const b = new THREE.Box3().setFromObject(o);
      const k = 0.5 / Math.max(b.getSize(new THREE.Vector3()).x, b.getSize(new THREE.Vector3()).z);
      o.scale.setScalar(k);
      const b2 = new THREE.Box3().setFromObject(o);
      o.position.set(hx + 0.35 - (b2.min.x + b2.max.x) / 2, hy + 1.9 - b2.min.y, hz - HD / 2 + 0.25 - (b2.min.z + b2.max.z) / 2);
      f.group.add(o);
    }
    this.group.add(f.group);
  }

  /* ------------------------------------------------------------- Campsite */
  private async camp(assets: Assets) {
    const L = landmark('camp');
    const f = new Frame(L.x, this.groundY(L.x, L.z), L.z, -0.6, this.col, (x, z) => this.groundY(x, z));
    const M = this.mats;
    // collapsed tent: sagging fabric over a broken frame
    const tent = new THREE.BufferGeometry();
    const pts: number[] = [];
    const segs = 10;
    for (let i = 0; i <= segs; i++) {
      for (let j = 0; j <= segs; j++) {
        const u = i / segs;
        const v = j / segs;
        const x = (u - 0.5) * 2.6;
        const z = (v - 0.5) * 2.2;
        const ridge = 1 - Math.abs(v - 0.5) * 2;
        const y = Math.max(0.05, ridge * 1.1 * (0.4 + 0.6 * Math.sin(u * Math.PI)) - 0.35 * Math.sin(u * 7) * Math.sin(v * 5) * 0.4) - (u > 0.6 ? (u - 0.6) * 1.6 * ridge : 0);
        // Draped over the ground under it, not over a flat plane.
        pts.push(x, f.groundAt(-2.5 + x, -1 + z) + Math.max(0.04, y), z);
      }
    }
    const idx: number[] = [];
    for (let i = 0; i < segs; i++) for (let j = 0; j < segs; j++) {
      const a = i * (segs + 1) + j;
      idx.push(a, a + 1, a + segs + 1, a + 1, a + segs + 2, a + segs + 1);
    }
    tent.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    tent.setIndex(idx);
    tent.computeVertexNormals();
    const tm = new THREE.Mesh(tent, M.fabric);
    tm.position.set(-2.5, 0, -1);
    tm.castShadow = true;
    tm.receiveShadow = true;
    f.group.add(tm);
    {
      const [wx, wz] = f.world(-2.5, -1);
      this.col.addBox(wx, wz, 1.3, 1.1, -f.ry, f.oy, f.oy + 1);
    }
    // fire ring
    const stoneMat = new THREE.MeshStandardMaterial({ color: 0x6f6d66, roughness: 0.95 });
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const s = new THREE.Mesh(new THREE.DodecahedronGeometry(0.16, 0), stoneMat);
      const sx = 1.8 + Math.cos(a) * 0.6;
      const sz = 1.2 + Math.sin(a) * 0.6;
      s.position.set(sx, f.groundAt(sx, sz) + 0.06, sz);
      s.rotation.set(a, a * 2, 0);
      s.castShadow = true;
      f.group.add(s);
    }
    const ashGeo = new THREE.CircleGeometry(0.5, 16);
    ashGeo.rotateX(-Math.PI / 2);
    {
      const ap = ashGeo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < ap.count; i++) ap.setY(i, f.groundAt(1.8 + ap.getX(i), 1.2 + ap.getZ(i)) + 0.03);
      ashGeo.computeVertexNormals();
    }
    const ash = new THREE.Mesh(ashGeo, new THREE.MeshStandardMaterial({ color: 0x1d1b19, roughness: 1 }));
    ash.position.set(1.8, 0, 1.2);
    f.group.add(ash);
    const [table, crate] = await Promise.all([assets.gltf('WoodenTable_01'), assets.gltf('wooden_crate_02')]);
    if (table) {
      const o = table.scene.clone(true);
      const b = new THREE.Box3().setFromObject(o);
      const k = 1.5 / Math.max(b.getSize(new THREE.Vector3()).x, b.getSize(new THREE.Vector3()).z);
      o.scale.setScalar(k);
      const b2 = new THREE.Box3().setFromObject(o);
      const ty = f.footprint(2, -2.4, 0.75, 0.45).min - 0.02;
      o.position.set(2 - (b2.min.x + b2.max.x) / 2, ty - b2.min.y, -2.4 - (b2.min.z + b2.max.z) / 2);
      o.rotation.z = 0.04;
      o.traverse((c) => ((c as THREE.Mesh).castShadow = true));
      f.group.add(o);
      const [wx, wz] = f.world(2, -2.4);
      this.col.addBox(wx, wz, 0.8, 0.45, -f.ry, f.oy + ty, f.oy + ty + 0.8);
      this.anchor(f, 'camp-table', 2.2, ty + b2.max.y - b2.min.y, -2.4);
      this.anchor(f, 'camp-notes', 1.6, ty + b2.max.y - b2.min.y, -2.3);
    }
    if (crate) {
      const o = crate.scene.clone(true);
      const b = new THREE.Box3().setFromObject(o);
      const k = 0.7 / Math.max(b.getSize(new THREE.Vector3()).x, b.getSize(new THREE.Vector3()).z);
      o.scale.setScalar(k);
      const b2 = new THREE.Box3().setFromObject(o);
      const cy = f.footprint(-0.2, -3.2, 0.35, 0.35).min - 0.02;
      o.position.set(-0.2 - (b2.min.x + b2.max.x) / 2, cy - b2.min.y, -3.2 - (b2.min.z + b2.max.z) / 2);
      o.traverse((c) => ((c as THREE.Mesh).castShadow = true));
      f.group.add(o);
      const [wx, wz] = f.world(-0.2, -3.2);
      this.col.addCircle(wx, wz, 0.45, f.oy, f.oy + 1);
      this.anchor(f, 'camp-crate', -0.2, cy + b2.max.y - b2.min.y, -3.2);
    }
    if (!this.anchors.has('camp-notes')) this.anchor(f, 'camp-notes', 1.6, f.groundAt(1.6, -2.3) + 0.85, -2.3);
    this.group.add(f.group);
  }

  /* ----------------------------------------------------- Landing clearing */
  private async lz(assets: Assets) {
    const L = landmark('lz');
    const f = new Frame(L.x + 4, this.groundY(L.x + 4, L.z - 3), L.z - 3, 0.8, this.col, (x, z) => this.groundY(x, z));
    const crate = await assets.gltf('wooden_crate_02');
    if (crate) {
      const o = crate.scene.clone(true);
      const b = new THREE.Box3().setFromObject(o);
      const k = 0.95 / Math.max(b.getSize(new THREE.Vector3()).x, b.getSize(new THREE.Vector3()).z);
      o.scale.setScalar(k);
      const b2 = new THREE.Box3().setFromObject(o);
      // Set into the snow at the lowest ground under it, so no corner hangs in the air.
      const base = f.footprint(0, 0, 0.5, 0.5).min - 0.03;
      o.position.set(-(b2.min.x + b2.max.x) / 2, base - b2.min.y, -(b2.min.z + b2.max.z) / 2);
      o.traverse((c) => {
        (c as THREE.Mesh).castShadow = true;
        (c as THREE.Mesh).receiveShadow = true;
      });
      f.group.add(o);
      this.col.addCircle(f.ox, f.oz, 0.6, f.oy, f.oy + 1.2);
      const top = base + b2.max.y - b2.min.y;
      this.anchor(f, 'lz-crate', 0, top, 0);
      this.anchor(f, 'lz-crate-a', -0.2, top, -0.15);
      this.anchor(f, 'lz-crate-b', 0.22, top, 0.1);
      this.anchor(f, 'lz-crate-c', -0.15, top, 0.2);
      this.anchor(f, 'lz-crate-d', 0.2, top, -0.2);
    }
    this.group.add(f.group);
  }

  /* ----------------------------------------------------------- Trail stakes */
  /**
   * Wooden lath stakes with a red reflector, every ~10 m on alternate sides of
   * every trail (how winter trails are commonly marked), so a packed trail in
   * open snow can be followed by eye, and by flashlight at night.
   */
  private trailMarkers() {
    const pts: { x: number; z: number; lean: number; rot: number }[] = [];
    const r = new Random(9157);
    const SPACING = 10;
    for (const t of TRAILS) {
      let side = 1;
      let carry = SPACING * 0.6;
      for (let i = 0; i < t.points.length - 1; i++) {
        const [ax, az] = t.points[i];
        const [bx, bz] = t.points[i + 1];
        const len = Math.hypot(bx - ax, bz - az);
        const dx = (bx - ax) / len;
        const dz = (bz - az) / len;
        for (let d = carry; d < len; d += SPACING) {
          const off = t.width * 0.5 + 0.55;
          const x = ax + dx * d - dz * off * side;
          const z = az + dz * d + dx * off * side;
          side = -side;
          // Not in the river, on the bridge or inside a clearing (stakes start where the trail leaves it).
          if (Math.abs(riverSignedDistance(x, z)) < riverHalfWidth(z) + 3) continue;
          if (LANDMARKS.some((l) => l.clearRadius > 0 && Math.hypot(x - l.x, z - l.z) < Math.max(8, l.clearRadius * 0.6))) continue;
          if (SIGNPOSTS.some((sp) => Math.hypot(x - sp.x, z - sp.z) < 2)) continue;
          pts.push({ x, z, lean: r.range(-0.06, 0.06), rot: r.range(0, Math.PI) });
        }
        carry = (carry - len) % SPACING;
        if (carry < 0) carry += SPACING;
      }
    }
    const H = 1.7;
    const stakeGeo = new THREE.BoxGeometry(0.06, H, 0.025);
    stakeGeo.translate(0, H / 2 - 0.25, 0); // 25 cm driven into the snow
    const tapeGeo = new THREE.BoxGeometry(0.066, 0.16, 0.031);
    tapeGeo.translate(0, H - 0.25 - 0.12, 0);
    const wood = new THREE.MeshStandardMaterial({ color: 0x8b7a62, roughness: 0.92 });
    // Retroreflective tape: dull by day, picked out by a flashlight at night.
    const tape = new THREE.MeshStandardMaterial({ color: 0xb3261e, roughness: 0.45, emissive: 0x5a0d08, emissiveIntensity: 0.35 });
    tape.userData.noSnow = true;
    const stakes = new THREE.InstancedMesh(stakeGeo, wood, pts.length);
    const tapes = new THREE.InstancedMesh(tapeGeo, tape, pts.length);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    pts.forEach((p, i) => {
      q.setFromEuler(e.set(p.lean, p.rot, -p.lean * 0.7));
      m.compose(new THREE.Vector3(p.x, this.groundY(p.x, p.z), p.z), q, new THREE.Vector3(1, 1, 1));
      stakes.setMatrixAt(i, m);
      tapes.setMatrixAt(i, m);
    });
    stakes.castShadow = true;
    stakes.receiveShadow = true;
    stakes.computeBoundingSphere();
    tapes.computeBoundingSphere();
    this.group.add(stakes, tapes);
    this.markerCount = pts.length;
  }

  /** Trail stakes placed (for tests). */
  markerCount = 0;

  /* -------------------------------------------------------------- Signposts */
  private signposts() {
    const M = this.mats;
    for (const s of SIGNPOSTS) {
      const gy = this.groundY(s.x, s.z);
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.14, 2.3, 0.14), M.post);
      post.position.set(s.x, gy + 1.0, s.z);
      post.castShadow = true;
      this.group.add(post);
      this.col.addCircle(s.x, s.z, 0.15, gy - 1, gy + 2.5);
      s.boards.forEach((b, i) => {
        const tex = signTexture(b.text);
        const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85 });
        const board = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.26, 0.04), [M.post, M.post, M.post, M.post, mat, mat]);
        const dx = b.toward[0] - s.x;
        const dz = b.toward[1] - s.z;
        const yaw = Math.atan2(-dz, dx); // local +x points toward the target
        board.rotation.y = yaw;
        board.position.set(s.x + Math.cos(yaw) * 0.72, gy + 1.9 - i * 0.32, s.z - Math.sin(yaw) * 0.72);
        board.castShadow = true;
        this.group.add(board);
      });
    }
  }

  dispose() {
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
  }
}
