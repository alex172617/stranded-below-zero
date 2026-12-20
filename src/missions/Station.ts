/**
 * Station power: the generator on skids behind the ranger cabin, well away
 * from the walls, runs the cabin light (and hums). The cabin radio has its own
 * battery. Scenery only: nothing about it needs repairing.
 */
import * as THREE from 'three';
import type { Game } from '../core/Game';
import { addSnow } from '../rendering/Shared';

export class Station {
  /** The generator is running (always: it is scenery). */
  readonly power = true;
  private genGroup = new THREE.Group();
  private genLamp: THREE.MeshStandardMaterial | null = null;
  private bulbMat: THREE.MeshStandardMaterial | null = null;
  private genPos = new THREE.Vector3();

  constructor(private g: Game) {}

  async setup() {
    await this.buildGenerator();
    this.setLights(true);
  }

  dispose() {
    this.genGroup.removeFromParent();
    this.g.audio.setEngine('generator', 0, 30);
  }

  /* ------------------------------------------------------------ Generator */
  private cabinFrame(): THREE.Object3D | null {
    return this.g.world.structures.anchors.get('cabin-door')?.parent ?? null;
  }

  private async buildGenerator() {
    const g = this.g;
    const cab = this.cabinFrame();
    if (!cab) return;
    cab.updateWorldMatrix(true, false);
    const ry = cab.rotation.y;
    const p = cab.localToWorld(new THREE.Vector3(1.0, 0, -9.6));
    p.y = g.world.hf.height(p.x, p.z);
    this.genPos.copy(p);
    const G = this.genGroup;
    G.position.copy(p);
    G.rotation.y = ry;
    G.updateMatrixWorld(true);
    // Ground under a local point, relative to the group's origin.
    const groundLocal = (x: number, z: number) => {
      const w = G.localToWorld(new THREE.Vector3(x, 0, z));
      return g.world.hf.height(w.x, w.z) - G.position.y;
    };
    // The skids sit on the lowest ground under them, so no end hangs over the slope.
    let skidBase = Infinity;
    for (const x of [-0.5, 0, 0.5]) for (const z of [-0.75, -0.25, 0.25, 0.75]) skidBase = Math.min(skidBase, groundLocal(x, z));
    G.position.y += skidBase - 0.03;
    G.updateMatrixWorld(true);
    const snowy = (c: number, r = 0.8, m = 0) => addSnow(new THREE.MeshStandardMaterial({ color: c, roughness: r, metalness: m }), { amount: 0.9, from: 0.3, to: 0.7 });
    const box = (w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number) => {
      const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      o.position.set(x, y + h / 2, z);
      o.castShadow = true;
      o.receiveShadow = true;
      G.add(o);
      return o;
    };
    const wood = snowy(0x5a4632, 0.9);
    const dark = new THREE.MeshStandardMaterial({ color: 0x1e1f21, roughness: 0.6, metalness: 0.5 });
    // The generator on its timber skid sled, and the corrugated roof of its lean-to:
    // modelled in Blender (scripts/blender/props.py). Node positions in the model:
    // intake grille (0.214, 0.638, 0.474), cable gland (-0.104, 0.407, 0.594).
    const gltf = await g.assets.gltf('station_generator');
    const unit = gltf?.scene.getObjectByName('generator');
    const intake = new THREE.Vector3(0.214, 0.638, 0.474);
    let cablePort = new THREE.Vector3(-0.104, 0.407, 0.594);
    if (gltf && unit) {
      const o = unit.clone(true);
      o.traverse((c) => {
        const mesh = c as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        const mat = mesh.material as THREE.MeshStandardMaterial;
        if (mat.name === 'run_lamp') {
          this.genLamp = mat.clone();
          this.genLamp.emissive.set(0x39ff6a);
          this.genLamp.emissiveIntensity = 0;
          mesh.material = this.genLamp;
        } else mesh.material = addSnow(mat.clone(), { amount: 0.9, from: 0.3, to: 0.7 });
      });
      G.add(o);
      o.updateMatrixWorld(true);
      const port = o.getObjectByName('cable_port');
      if (port) cablePort = G.worldToLocal(port.getWorldPosition(new THREE.Vector3()));
      const it = o.getObjectByName('intake');
      if (it) intake.copy(G.worldToLocal(it.getWorldPosition(new THREE.Vector3())));
    } else {
      // Fallback if the model fails to load: skids, engine block, tank, frame, muffler and panel from boxes.
      const steel = snowy(0x3c4a3e, 0.55, 0.4);
      box(0.12, 0.14, 1.5, wood, -0.45, 0, 0);
      box(0.12, 0.14, 1.5, wood, 0.45, 0, 0);
      box(1.2, 0.06, 1.4, wood, 0, 0.14, 0);
      box(0.95, 0.55, 0.6, steel, 0, 0.2, 0);
      box(0.7, 0.18, 0.42, snowy(0xa8822c, 0.5, 0.3), 0.05, 0.75, 0);
      for (const [x, z] of [[-0.5, -0.33], [0.5, -0.33], [-0.5, 0.33], [0.5, 0.33]]) box(0.04, 0.8, 0.04, dark, x, 0.2, z);
      box(0.3, 0.2, 0.02, dark, -0.2, 0.42, 0.31);
      this.genLamp = new THREE.MeshStandardMaterial({ color: 0x1c2a1c, emissive: 0x39ff6a, emissiveIntensity: 0 });
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.018, 8, 6), this.genLamp);
      lamp.position.set(-0.28, 0.55, 0.325);
      G.add(lamp);
      intake.set(0.05, 0.39, 0.45);
      cablePort = new THREE.Vector3(0, 0.3, 0.5);
    }
    // Lean-to: four posts in the snow, the roof sloping down toward the cabin side (+z).
    // The roof's two purlins run across at z = ±0.7, so the posts stand under them.
    const ROOF_Y = 1.575; // underside of the purlins at z = 0
    const SLOPE = Math.tan(0.13);
    for (const [x, z] of [[-0.8, -0.7], [0.8, -0.7], [-0.8, 0.7], [0.8, 0.7]]) {
      const top = ROOF_Y - z * SLOPE;
      const foot = groundLocal(x, z) - 0.12;
      box(0.08, top - foot, 0.08, wood, x, foot, z);
    }
    const roofSrc = gltf?.scene.getObjectByName('shelter_roof');
    if (roofSrc) {
      const roof = roofSrc.clone(true);
      const rb = new THREE.Box3().setFromObject(roof);
      roof.position.set(0, 0, 0);
      roof.rotation.set(0.13, 0, 0);
      // Origin at the sheet's centre: lift it so the purlins' underside meets the posts.
      roof.position.y = ROOF_Y + (roofSrc.position.y - rb.min.y);
      roof.traverse((c) => {
        const mesh = c as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.material = addSnow((mesh.material as THREE.MeshStandardMaterial).clone(), { amount: 1, from: 0.3, to: 0.7 });
      });
      G.add(roof);
    } else {
      const roof = box(1.9, 0.05, 2.0, snowy(0x6b6259, 0.6, 0.5), 0, ROOF_Y, 0);
      roof.rotation.x = 0.13;
    }
    // Cable to the cabin wall
    const wall = cab.localToWorld(new THREE.Vector3(1.0, 0, -2.9));
    // Lying on the snow all the way, not strung straight through the air or the ground.
    // From the panel's cable gland down to the snow, then lying on it all the way.
    const a = new THREE.Vector3(cablePort.x, 0, cablePort.z + 0.25);
    const b = G.worldToLocal(wall.clone());
    const cablePts: THREE.Vector3[] = [cablePort.clone()];
    const steps = Math.max(2, Math.ceil(a.distanceTo(b) / 0.5));
    for (let i = 0; i <= steps; i++) {
      const q = a.clone().lerp(b, i / steps);
      q.y = groundLocal(q.x, q.z) + 0.03;
      cablePts.push(q);
    }
    const cable = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(cablePts), steps * 2, 0.015, 5), dark);
    G.add(cable);
    // Bulb on the cabin ceiling
    this.bulbMat = new THREE.MeshStandardMaterial({ color: 0xfff1d6, emissive: 0xffd9a0, emissiveIntensity: 0 });
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.05, 10, 8), this.bulbMat);
    bulb.position.set(0, 2.85, 0);
    cab.add(bulb);
    const flex = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.3, 4), dark);
    flex.position.set(0, 3.03, 0);
    cab.add(flex);

    g.scene.add(G);
    g.world.collision.addBox(p.x, p.z, 0.95, 1.0, -ry, p.y, p.y + 1.7, 'generator');
  }

  private setLights(on: boolean) {
    const glow = this.g.world.structures.cabinLight;
    if (glow) {
      if (on) {
        glow.position.set(0, 2.7, 0);
        glow.color.set(0xffe2b8);
        glow.intensity = 8;
        glow.distance = 10;
      } else {
        glow.position.set(2.6, 0.95, -1.4);
        glow.color.set(0xff8a3a);
        glow.intensity = 1.5;
        glow.distance = 6;
      }
    }
    if (this.bulbMat) this.bulbMat.emissiveIntensity = on ? 2.2 : 0;
    if (this.genLamp) this.genLamp.emissiveIntensity = on ? 1.5 : 0;
  }

  /* ---------------------------------------------------------------- Frame */
  update(dt: number) {
    const g = this.g;
    const cam = g.camera.position;
    // Generator hum
    const dGen = cam.distanceTo(this.genPos);
    g.audio.setEngine('generator', this.power ? Math.min(0.5, 6 / (dGen + 4)) * (g.sheltered ? 0.35 : 1) : 0, 30);
  }
}
