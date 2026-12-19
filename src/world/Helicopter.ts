/**
 * Generic, unbranded utility helicopter with spinning rotors, a searchlight and a
 * cabin interior for the first-person intro. Movement is scripted along keyframed
 * paths by the cinematic/mission code.
 *
 * The constructor builds a simple primitive version; `load()` swaps in the
 * Blender-built model (public/assets/models/heli_utility.glb, made by
 * scripts/blender/heli.py) and keeps the primitive one if the file fails to load.
 */
import * as THREE from 'three';
import type { Assets } from '../core/Assets';

/** The interior (seats, pilot, panel) is drawn only when the camera is this close. */
const INTERIOR_DIST = 45;

export class Helicopter {
  readonly root = new THREE.Group();
  readonly body = new THREE.Group();
  private mainRotor: THREE.Object3D = new THREE.Group();
  private tailRotor: THREE.Object3D = new THREE.Group();
  private disc!: THREE.Mesh;
  /** Primitive airframe, replaced by the model in `load()`. */
  private primitive = new THREE.Group();
  /**
   * The searchlight lives in the scene, not in the helicopter: the helicopter is hidden at
   * times, and a light that comes and goes changes the scene's light count, which makes
   * three.js recompile every material (a half-second stall when the intro starts). It
   * follows `lampAnchor` and `lampAim`, and is dark while the helicopter is hidden.
   * Add it with `addLightsTo(scene)`.
   */
  readonly searchlight: THREE.SpotLight;
  private lampAnchor = new THREE.Object3D();
  private lampAim = new THREE.Object3D();
  readonly interior = new THREE.Group();
  /** True once the Blender-built model replaced the primitive one. */
  modelLoaded = false;
  /** Seat position for the first-person intro (body space). */
  readonly seat = new THREE.Vector3(0.45, 1.35, 0.35);
  rotorSpeed = 0;

  constructor() {
    const paint = new THREE.MeshStandardMaterial({ color: 0xd9d6cc, roughness: 0.45, metalness: 0.3 });
    const stripe = new THREE.MeshStandardMaterial({ color: 0xd9733b, roughness: 0.5, metalness: 0.2 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x23272a, roughness: 0.6, metalness: 0.5 });
    const glass = new THREE.MeshStandardMaterial({ color: 0x1b2a33, roughness: 0.05, metalness: 0.2, transparent: true, opacity: 0.45 });
    const interiorMat = new THREE.MeshStandardMaterial({ color: 0x3a3d3a, roughness: 0.85, metalness: 0.1, side: THREE.DoubleSide });

    // Fuselage: lathe profile, front = -z
    const prof = [
      [0.02, -2.6], [0.5, -2.45], [0.85, -2.0], [1.0, -1.2], [1.05, 0.0], [1.0, 1.0], [0.8, 1.7], [0.45, 2.3], [0.25, 2.6],
    ].map(([r, z]) => new THREE.Vector2(r, z));
    const fus = new THREE.Mesh(new THREE.LatheGeometry(prof, 24), paint);
    fus.rotation.x = Math.PI / 2;
    fus.scale.set(1, 1, 0.92);
    fus.position.y = 1.4;
    this.primitive.add(fus);
    // windshield bubble
    const ws = new THREE.Mesh(new THREE.SphereGeometry(1.0, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2.2), glass);
    ws.rotation.x = -Math.PI / 2 - 0.35;
    ws.position.set(0, 1.55, -1.75);
    ws.scale.set(0.95, 0.9, 0.75);
    this.primitive.add(ws);
    // stripe
    const st = new THREE.Mesh(new THREE.CylinderGeometry(1.06, 1.06, 0.35, 24, 1, true), stripe);
    st.rotation.x = Math.PI / 2;
    st.position.set(0, 1.4, 0.4);
    this.primitive.add(st);
    // tail boom
    const boom = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.38, 5.4, 12), paint);
    boom.rotation.x = Math.PI / 2;
    boom.position.set(0, 1.7, 4.9);
    this.primitive.add(boom);
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.3, 0.9), stripe);
    fin.position.set(0, 2.3, 7.4);
    fin.rotation.x = -0.35;
    this.primitive.add(fin);
    const stab = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.06, 0.45), paint);
    stab.position.set(0, 1.75, 6.6);
    this.primitive.add(stab);
    // engine housing & mast
    const eng = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.55, 2.0), paint);
    eng.position.set(0, 2.55, 0.5);
    this.primitive.add(eng);
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 0.6, 10), dark);
    mast.position.set(0, 3.05, 0.1);
    this.primitive.add(mast);
    // skids
    for (const s of [-1, 1]) {
      const skid = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 3.6, 8), dark);
      skid.rotation.x = Math.PI / 2;
      skid.position.set(s * 1.05, 0.05, -0.2);
      this.primitive.add(skid);
      for (const z of [-1.0, 0.8]) {
        const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.9, 6), dark);
        strut.position.set(s * 0.95, 0.45, z);
        strut.rotation.z = s * 0.25;
        this.primitive.add(strut);
      }
    }
    // main rotor (4 blades)
    for (let i = 0; i < 4; i++) {
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.04, 5.2), dark);
      blade.position.z = 2.6;
      const arm = new THREE.Group();
      arm.rotation.y = (i / 4) * Math.PI * 2;
      arm.add(blade);
      this.mainRotor.add(arm);
    }
    // motion blur disc for fast rotation
    const disc = new THREE.Mesh(new THREE.CircleGeometry(5.3, 48), new THREE.MeshBasicMaterial({ color: 0x1a1c1e, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false }));
    disc.rotation.x = -Math.PI / 2;
    disc.name = 'disc';
    this.disc = disc;
    this.mainRotor.add(disc);
    this.mainRotor.position.set(0, 3.38, 0.1);
    this.primitive.add(this.mainRotor);
    for (let i = 0; i < 2; i++) {
      const b = new THREE.Mesh(new THREE.BoxGeometry(0.03, 1.3, 0.12), dark);
      b.rotation.x = (i * Math.PI) / 2;
      this.tailRotor.add(b);
    }
    this.tailRotor.position.set(0.25, 2.3, 7.4);
    this.primitive.add(this.tailRotor);
    this.body.add(this.primitive);

    // Searchlight under the nose
    this.searchlight = new THREE.SpotLight(0xfff1d6, 0, 120, 0.32, 0.5, 1.6);
    this.lampAnchor.position.set(0, 0.55, -2.0);
    this.lampAim.position.set(0, -20, -14);
    this.body.add(this.lampAnchor, this.lampAim);

    // Interior frame visible in first person: door frame, seats, ceiling, console
    const ceil = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.05, 3.0), interiorMat);
    ceil.position.set(0, 2.32, 0.1);
    this.interior.add(ceil);
    const floor = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.05, 3.2), interiorMat);
    floor.position.set(0, 0.6, 0.1);
    this.interior.add(floor);
    for (const z of [-0.9, 1.1]) {
      const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.09, 1.75, 0.12), interiorMat);
      pillar.position.set(0.98, 1.45, z);
      this.interior.add(pillar);
    }
    const seatMat = new THREE.MeshStandardMaterial({ color: 0x2c3a30, roughness: 0.9 });
    for (const x of [-0.45, 0.45]) {
      const back = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.75, 0.1), seatMat);
      back.position.set(x, 1.3, 1.0);
      const base = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.1, 0.5), seatMat);
      base.position.set(x, 0.98, 0.75);
      this.interior.add(back, base);
    }
    const console_ = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.35, 0.5), new THREE.MeshStandardMaterial({ color: 0x15181a, roughness: 0.6, emissive: 0x0a2010, emissiveIntensity: 0.6 }));
    console_.position.set(0, 1.25, -1.35);
    console_.rotation.x = -0.5;
    this.interior.add(console_);
    // pilot silhouette (simple, faceless)
    const pilotMat = new THREE.MeshStandardMaterial({ color: 0x3d4436, roughness: 0.9 });
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.45, 4, 8), pilotMat);
    torso.position.set(-0.45, 1.45, -0.6);
    const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 10), new THREE.MeshStandardMaterial({ color: 0xcfcac0, roughness: 0.4 }));
    helmet.position.set(-0.45, 1.98, -0.6);
    this.interior.add(torso, helmet);
    this.interior.visible = false;
    this.body.add(this.interior);

    this.body.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.name !== 'disc') {
        m.castShadow = true;
      }
    });
    this.root.add(this.body);
    this.root.visible = false;
  }

  /**
   * Replaces the primitive airframe with the Blender-built model. Node contract
   * (see DEVELOPMENT.md): heli_body, heli_glass, heli_interior, main_rotor (spins
   * about local Y), tail_rotor (spins about local X), seat_eye, searchlight.
   * Returns false, keeping the primitive helicopter, if the model is missing or incomplete.
   */
  async load(assets: Assets): Promise<boolean> {
    const gltf = await assets.gltf('heli_utility');
    if (!gltf) return false;
    const model = gltf.scene;
    const get = (n: string) => model.getObjectByName(n);
    const [body, glass, interior, main, tail, eye, lamp] = ['heli_body', 'heli_glass', 'heli_interior', 'main_rotor', 'tail_rotor', 'seat_eye', 'searchlight'].map(get);
    if (!body || !glass || !interior || !main || !tail || !eye || !lamp) {
      console.warn('heli_utility.glb is missing named nodes; keeping the primitive helicopter');
      return false;
    }
    model.updateMatrixWorld(true);
    // body-space positions (the model root sits at the body origin)
    const at = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3());
    this.seat.copy(at(eye));
    const lampPos = at(lamp);
    const aim = this.lampAim.position.clone().sub(this.lampAnchor.position); // keep the scripted beam angle
    this.lampAnchor.position.copy(lampPos);
    this.lampAim.position.copy(lampPos).add(aim);

    // swap the airframe; the interior moves into the existing `interior` group the game toggles
    this.body.remove(this.primitive);
    this.disposeTree(this.primitive, this.disc);
    for (const c of [...this.interior.children]) {
      this.interior.remove(c);
      this.disposeTree(c);
    }
    interior.removeFromParent();
    this.interior.add(interior);
    this.mainRotor = main;
    this.tailRotor = tail;
    this.disc.removeFromParent();
    main.add(this.disc);

    model.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      const transparent = mats.some((mt) => mt.transparent);
      m.castShadow = !transparent;
      m.receiveShadow = !transparent;
      if (transparent) for (const mt of mats) mt.depthWrite = false;
    });
    // the cabin contents sit inside the shell: receive shadows, never cast them
    interior.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) o.castShadow = false;
    });
    glass.renderOrder = 1;
    this.body.add(model);
    this.modelLoaded = true;
    return true;
  }

  private disposeTree(root: THREE.Object3D, keep?: THREE.Object3D) {
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || o === keep) return;
      m.geometry.dispose();
      for (const mt of Array.isArray(m.material) ? m.material : [m.material]) mt.dispose();
    });
  }

  /** Puts the searchlight in the scene for good (see `searchlight`). */
  addLightsTo(scene: THREE.Object3D) {
    scene.add(this.searchlight, this.searchlight.target);
  }

  update(dt: number, camera?: THREE.Vector3) {
    // The searchlight follows the nose; dark while the helicopter is hidden.
    if (this.root.visible) {
      this.root.updateMatrixWorld(true);
      this.lampAnchor.getWorldPosition(this.searchlight.position);
      this.lampAim.getWorldPosition(this.searchlight.target.position);
      this.searchlight.target.updateMatrixWorld();
    } else this.searchlight.intensity = 0;
    this.mainRotor.rotation.y += this.rotorSpeed * dt * 28;
    this.tailRotor.rotation.x += this.rotorSpeed * dt * 70;
    (this.disc.material as THREE.MeshBasicMaterial).opacity = 0.16 * Math.min(1, this.rotorSpeed);
    // Cabin contents only when close enough to see through the windows (or sitting inside).
    if (camera && this.root.visible) {
      this.interior.visible = this.root.position.distanceTo(camera) < INTERIOR_DIST;
    }
  }
}
