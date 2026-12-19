/**
 * Station power and the old snowmachine.
 *
 *  - The station generator stands on skids behind the ranger cabin, well away
 *    from the walls, and feeds the cabin's light and radio. It quits during the
 *    storm (Chapter 2: communications go dark). Restoring it means digging the
 *    drifted snow out of its intake, fitting a new spark plug (the equipment
 *    shed), refuelling it from a can (only the abandoned research camp has
 *    fuel left) and pull-starting it (Chapter 3).
 *  - The station's old snowmachine was left at the abandoned research camp with
 *    a dry tank and a fouled plug. With a new plug and a can of fuel it runs,
 *    and the player can ride it out along the Winter Trail (the Self-Rescue
 *    ending), but only in daylight and out of the storm.
 */
import * as THREE from 'three';
import type { Game } from '../core/Game';
import type { Mission } from './Mission';
import type { Box } from '../physics/Collision';
import { landmark } from '../world/Layout';
import { addSnow } from '../rendering/Shared';
import { windChillC } from '../environment/Environment';

/** Snowmachine top speed on the trail (m/s): about 40 km/h. */
export const SLED_MAX = 11;
const UP = new THREE.Vector3(0, 1, 0);

export class Station {
  /** The station has power (generator running). On at the start; lost in the storm. */
  power = true;
  powerLost = false;
  readonly gen = { inspected: false, snow: true, plug: false, fuelled: false };
  readonly sled = { inspected: false, plug: false, fuelled: false, running: false };
  riding = false;
  readonly sledGroup = new THREE.Group();
  private genGroup = new THREE.Group();
  private intakeSnow: THREE.Object3D | null = null;
  private genLamp: THREE.MeshStandardMaterial | null = null;
  private bulbMat: THREE.MeshStandardMaterial | null = null;
  private genPos = new THREE.Vector3();
  private sledBox: Box | null = null;
  private sledHeading = 0;
  private flickerT = -1;
  private sledLamp: THREE.MeshStandardMaterial | null = null;

  constructor(private g: Game, private m: Mission) {}

  async setup() {
    await this.buildGenerator();
    this.buildSled();
    this.setLights(true);
  }

  dispose() {
    this.genGroup.removeFromParent();
    this.sledGroup.removeFromParent();
    this.g.audio.setEngine('sled', 0, 30);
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
    // Drifted snow packed into the air intake grille (the side facing the cabin), with spill
    // below it: lumpy, flat-backed drifts, not balls. It blows in with the storm and is dug out in play.
    const snowMat = new THREE.MeshStandardMaterial({ color: 0xc9d3de, roughness: 1 });
    const drift = (sx: number, sy: number, sz: number, x: number, y: number, z: number, seed: number) => {
      const geo = new THREE.SphereGeometry(1, 28, 18); // indexed, so the normals come out smooth
      const v = new THREE.Vector3();
      const pa = geo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pa.count; i++) {
        v.fromBufferAttribute(pa, i);
        const n = 1 + 0.1 * Math.sin(v.x * 4.1 + seed) * Math.cos(v.y * 3.7 - seed) + 0.05 * Math.sin(v.z * 7.3 + seed * 2);
        v.multiplyScalar(n);
        if (v.z < -0.2) v.z = -0.2; // pressed flat against the grille
        if (v.y < -0.55) v.y = -0.55; // settled flat underneath
        pa.setXYZ(i, v.x, v.y, v.z);
      }
      geo.computeVertexNormals();
      const m = new THREE.Mesh(geo, snowMat);
      m.scale.set(sx, sy, sz);
      m.position.set(x, y, z);
      m.castShadow = true;
      m.receiveShadow = true;
      return m;
    };
    this.intakeSnow = new THREE.Group();
    this.intakeSnow.add(
      drift(0.14, 0.19, 0.065, intake.x - 0.02, intake.y - 0.07, intake.z, 1.3),
    );
    this.intakeSnow.visible = this.powerLost && this.gen.snow;
    G.add(this.intakeSnow);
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
    g.interactions.add({
      id: 'station-gen', position: p.clone().add(new THREE.Vector3(0, 0.7, 0)), radius: 0.8, reach: 2.6,
      enabled: () => true,
      prompt: () => this.genPrompt(),
      action: () => this.useGenerator(),
    });
  }

  private genPrompt(): string {
    const inv = this.g.inventory;
    if (this.power) return this.powerLost ? 'Station generator (running)' : 'Station generator (running)';
    if (!this.gen.inspected) return 'Check the station generator';
    if (this.gen.snow) return 'Dig the snow out of the air intake (about 10 min)';
    if (!this.gen.plug) return inv.has('sparkplug') ? 'Fit a new spark plug (about 10 min)' : 'Generator: fouled spark plug (needs a new plug)';
    if (!this.gen.fuelled) return inv.has('fuel') ? 'Refuel the generator' : 'Generator: the tank is dry (needs a fuel can)';
    return 'Pull-start the generator';
  }

  private useGenerator() {
    const g = this.g;
    const inv = g.inventory;
    if (this.power) {
      this.m.thought(this.powerLost ? 'Running steady. The station has power again.' : 'The station generator. It powers the cabin light and the radio.', 3500);
      return;
    }
    if (!this.gen.inspected) {
      this.gen.inspected = true;
      this.m.thought('Dead. The tank is dry, drifted snow has packed the air intake solid, and the plug is fouled black. A new plug from the shed, and fuel: the old research camp up the survey path is the only place left with any.', 7000);
      this.m.refreshObjective();
      return;
    }
    if (this.gen.snow) {
      this.timed(10, () => {
        this.gen.snow = false;
        this.intakeSnow?.removeFromParent();
        g.hud.notify('Intake cleared');
        this.m.refreshObjective();
      });
      return;
    }
    if (!this.gen.plug) {
      if (!inv.has('sparkplug')) {
        this.m.thought('It will never fire on that plug. The equipment shed keeps small-engine parts.', 4000);
        return;
      }
      this.timed(this.m.fineWork(10), () => {
        inv.remove('sparkplug', 1, 'used');
        this.gen.plug = true;
        g.hud.notify('New spark plug fitted');
        this.m.refreshObjective();
      });
      return;
    }
    if (!this.gen.fuelled) {
      if (!inv.has('fuel')) {
        this.m.thought('Bone dry. I need a can of fuel. The old research camp up the survey path.', 4500);
        return;
      }
      inv.remove('fuel', 1, 'used');
      this.gen.fuelled = true;
      g.audio.splash(false);
      g.hud.notify('Generator refuelled');
      this.m.refreshObjective();
      return;
    }
    // Pull-start: it catches on the third pull.
    g.audio.crackle(0.5);
    window.setTimeout(() => g.audio.crackle(0.6), 700);
    window.setTimeout(() => {
      this.setPower(true);
      g.hud.notify('Generator running · station power restored');
      this.m.onPowerRestored();
    }, 1500);
  }

  /** Plain data for a checkpoint. */
  snapshot() {
    return { power: this.power, powerLost: this.powerLost, gen: { ...this.gen }, sled: { ...this.sled, running: false } };
  }

  /** Puts a checkpoint back (after the station has been built). */
  restore(s: ReturnType<Station['snapshot']>) {
    Object.assign(this.gen, s.gen);
    Object.assign(this.sled, s.sled);
    this.power = s.power;
    this.powerLost = s.powerLost;
    this.setLights(s.power);
    if (this.intakeSnow) this.intakeSnow.visible = this.powerLost && this.gen.snow;
    if (!this.gen.snow) this.intakeSnow?.removeFromParent();
  }

  /** Station power on or off (the cabin light, the radio and the generator's hum). */
  setPower(on: boolean) {
    this.power = on;
    if (!on) {
      this.powerLost = true;
      if (this.intakeSnow && this.gen.snow) this.intakeSnow.visible = true;
      this.flickerT = 0;
    } else this.setLights(true);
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

  /* ----------------------------------------------------------- Snowmachine */
  private buildSled() {
    const g = this.g;
    const c = landmark('camp');
    const x = c.x - 7, z = c.z - 3;
    const to = { x: -144 - x, z: -81 - z }; // facing the Winter Trail
    this.sledHeading = Math.atan2(-to.x, -to.z);
    const S = this.sledGroup;
    const snowy = (col: number, r = 0.6, m = 0.1) => addSnow(new THREE.MeshStandardMaterial({ color: col, roughness: r, metalness: m }), { amount: 1, from: 0.35, to: 0.75 });
    const hood = snowy(0x7a2c24, 0.5, 0.2);
    const black = snowy(0x1b1c1e, 0.7, 0.1);
    const steel = new THREE.MeshStandardMaterial({ color: 0x5d6166, roughness: 0.45, metalness: 0.7 });
    const rubber = new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 0.95 });
    const box = (w: number, h: number, d: number, mat: THREE.Material, px: number, py: number, pz: number, rx = 0) => {
      const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      o.position.set(px, py, pz);
      o.rotation.x = rx;
      o.castShadow = true;
      o.receiveShadow = true;
      S.add(o);
      return o;
    };
    // Track and tunnel (rear)
    box(0.4, 0.3, 1.7, rubber, 0, 0.18, 0.5);
    box(0.58, 0.06, 1.85, black, 0, 0.36, 0.45);
    for (const sx of [-1, 1]) box(0.04, 0.2, 1.85, black, sx * 0.29, 0.28, 0.45);
    // Seat: a padded, rounded bench
    const seat = new THREE.Mesh(new THREE.CapsuleGeometry(0.13, 0.85, 4, 10), black);
    seat.rotation.x = Math.PI / 2;
    seat.scale.set(1.6, 1, 0.75);
    seat.position.set(0, 0.5, 0.55);
    seat.castShadow = true;
    S.add(seat);
    // Rear grab bar
    box(0.5, 0.03, 0.03, steel, 0, 0.45, 1.36);
    // Belly pan and a rounded cowl over the engine, sloping to the nose
    box(0.84, 0.24, 1.0, hood, 0, 0.3, -0.6);
    const cowl = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), hood);
    cowl.scale.set(0.43, 0.34, 0.62);
    cowl.position.set(0, 0.42, -0.55);
    cowl.castShadow = true;
    cowl.receiveShadow = true;
    S.add(cowl);
    // Pale side stripes
    const trim = new THREE.MeshStandardMaterial({ color: 0xb9b6ae, roughness: 0.6 });
    for (const sx of [-1, 1]) box(0.01, 0.05, 0.9, trim, sx * 0.425, 0.36, -0.6);
    // Windshield
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.3), new THREE.MeshStandardMaterial({ color: 0x9fb4c4, roughness: 0.1, metalness: 0.2, transparent: true, opacity: 0.35, side: THREE.DoubleSide }));
    glass.position.set(0, 0.86, -0.22);
    glass.rotation.x = -0.45;
    S.add(glass);
    // Handlebar
    box(0.06, 0.22, 0.06, steel, 0, 0.78, -0.08);
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.82, 8), steel);
    bar.rotation.z = Math.PI / 2;
    bar.position.set(0, 0.9, -0.06);
    S.add(bar);
    for (const sx of [-1, 1]) {
      const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.13, 8), rubber);
      grip.rotation.z = Math.PI / 2;
      grip.position.set(sx * 0.37, 0.9, -0.06);
      S.add(grip);
      // Skis with upturned tips, on spindles
      box(0.11, 0.035, 1.15, steel, sx * 0.48, 0.03, -0.75);
      box(0.11, 0.035, 0.22, steel, sx * 0.48, 0.1, -1.38, 0.6);
      box(0.05, 0.3, 0.05, steel, sx * 0.48, 0.2, -0.75);
      box(0.32, 0.04, 0.05, steel, sx * 0.3, 0.3, -0.75);
    }
    // Headlight
    this.sledLamp = new THREE.MeshStandardMaterial({ color: 0xd9dde0, emissive: 0xfff2d0, emissiveIntensity: 0 });
    const lamp = new THREE.Mesh(new THREE.CircleGeometry(0.07, 12), this.sledLamp);
    lamp.position.set(0, 0.5, -1.105);
    lamp.rotation.y = Math.PI;
    S.add(lamp);
    // Parked on the slope: tilted to the ground under it, as when it is ridden.
    S.position.set(x, g.world.hf.height(x, z), z);
    S.quaternion.setFromUnitVectors(UP, g.world.hf.normal(x, z)).multiply(new THREE.Quaternion().setFromAxisAngle(UP, this.sledHeading));
    // Then down until both skis and the track are in the snow (the ground curves under it).
    S.updateMatrixWorld(true);
    let lift = -Infinity;
    for (const [cx, cz] of [[-0.48, -1.2], [0.48, -1.2], [-0.48, -0.3], [0.48, -0.3], [0, 0.0], [0, 1.25]]) {
      const w = S.localToWorld(new THREE.Vector3(cx, 0.01, cz));
      lift = Math.max(lift, w.y - g.world.hf.height(w.x, w.z));
    }
    S.position.y -= Math.min(0.2, Math.max(0, lift)) + 0.02;
    g.scene.add(S);
    this.sledBox = g.world.collision.addBox(x, z, 0.55, 1.3, -this.sledHeading, S.position.y, S.position.y + 1, 'sled');
    g.interactions.add({
      id: 'sled', position: S.position.clone().add(new THREE.Vector3(0, 0.7, 0)), radius: 1.0, reach: 2.8,
      enabled: () => !this.riding,
      prompt: () => this.sledPrompt(),
      action: () => this.useSled(),
    });
  }

  private sledPrompt(): string {
    const inv = this.g.inventory;
    const s = this.sled;
    if (!s.inspected) return 'Look over the old snowmachine';
    if (!s.plug) return inv.has('sparkplug') ? 'Fit the new spark plug (about 10 min)' : 'Snowmachine: fouled spark plug (needs a new plug)';
    if (!s.fuelled) return inv.has('fuel') ? 'Refuel the snowmachine' : 'Snowmachine: the tank is dry (needs a fuel can)';
    if (!s.running) return 'Pull-start the snowmachine';
    return 'Ride the snowmachine';
  }

  private useSled() {
    const g = this.g;
    const inv = g.inventory;
    const s = this.sled;
    if (!s.inspected) {
      s.inspected = true;
      this.m.thought('The station\'s old snowmachine, left out here. Tank dry, plug fouled black. A new plug and a can of fuel might get it running.', 6500);
      return;
    }
    if (!s.plug) {
      if (!inv.has('sparkplug')) {
        this.m.thought('I need a new spark plug. The equipment shed keeps small-engine parts.', 4000);
        return;
      }
      this.timed(this.m.fineWork(10), () => {
        inv.remove('sparkplug', 1, 'used');
        s.plug = true;
        g.hud.notify('New spark plug fitted');
      });
      return;
    }
    if (!s.fuelled) {
      if (!inv.has('fuel')) {
        this.m.thought('The tank is dry. I need a can of fuel.', 3500);
        return;
      }
      inv.remove('fuel', 1, 'used');
      s.fuelled = true;
      g.audio.splash(false);
      g.hud.notify('Snowmachine refuelled');
      return;
    }
    if (!s.running) {
      g.audio.crackle(0.5);
      window.setTimeout(() => g.audio.crackle(0.6), 600);
      window.setTimeout(() => {
        s.running = true;
        this.m.complete('sled');
        if (this.sledLamp) this.sledLamp.emissiveIntensity = 1.2;
        g.hud.notify('The snowmachine is running');
        this.m.thought('It runs. Rough, but it runs. The Winter Trail west of camp goes all the way out to the highway.', 5500);
      }, 1300);
      return;
    }
    this.rideDialog();
  }

  private rideDialog() {
    const g = this.g;
    const env = g.env;
    if (env.grounded() || env.w.snow > 0.45) {
      this.m.thought('Not in this. In a whiteout I would lose the trail in a minute.', 4000);
      return;
    }
    if (env.lightLevel() === 'dark') {
      this.m.thought('Not in the dark. One wrong turn out there and nobody would know where to look.', 4500);
      return;
    }
    const ex = env.exposure();
    const riding = windChillC(ex.airC, ex.windKmh + SLED_MAX * 3.6);
    const told = this.m.contactMade;
    g.pauseForModal();
    g.modals.dialog('Ride out on the snowmachine', [
      'The Winter Trail runs west from the camp toward the highway: a long ride on an old machine.',
      told ? 'Dispatch knows you are here, but not that you are leaving.' : 'Nobody knows you are leaving. If the machine breaks down on the trail, no one will know where to look.',
      'Riding makes your own wind. Cover your face and keep your hands covered: mittens are warmer than gloves.',
    ], [
      ['Air', `${Math.round(ex.airC)} °C`],
      ['Wind chill at riding speed (about 40 km/h)', `${Math.round(riding)} °C`],
      ['Daylight left', `${Math.max(0, Math.round(env.minutesUntilDark()))} min`],
    ], [
      { label: 'Ride out', primary: true, action: () => { g.resumeFromModal(); this.mount(); } },
      { label: 'Not now', action: () => g.resumeFromModal() },
    ]);
  }

  private mount() {
    const g = this.g;
    const S = this.sledGroup;
    this.riding = true;
    if (this.sledBox) this.sledBox.enabled = false;
    const p = S.position;
    g.player.spawn(p.x + Math.sin(this.sledHeading) * 0.65, p.z + Math.cos(this.sledHeading) * 0.65, this.sledHeading);
    g.player.vehicle = { speed: 0, heading: this.sledHeading, maxSpeed: SLED_MAX };
    this.m.refreshObjective();
    g.hud.notify('W throttle · S brake · A/D steer · E to get off', 'info', 6000);
  }

  /** Get off (only when nearly stopped). */
  dismount() {
    const g = this.g;
    const v = g.player.vehicle;
    if (!v) return;
    if (Math.abs(v.speed) > 1.5) {
      g.hud.notify('Slow down first (S)');
      return;
    }
    this.riding = false;
    this.sledHeading = v.heading;
    g.player.vehicle = null;
    const p = this.sledGroup.position;
    const side = new THREE.Vector3(Math.cos(v.heading), 0, -Math.sin(v.heading));
    g.player.spawn(p.x + side.x * 1.1, p.z + side.z * 1.1, g.player.yaw);
    // The collision grid is indexed by position: park a new box where the machine stopped.
    this.sledBox = g.world.collision.addBox(p.x, p.z, 0.55, 1.3, -v.heading, p.y, p.y + 1, 'sled');
    const it = g.interactions.list.find((i) => i.id === 'sled');
    if (it) it.position.copy(p).add(new THREE.Vector3(0, 0.7, 0));
    this.m.refreshObjective();
  }

  get rideSpeed(): number {
    return this.riding ? Math.abs(this.g.player.vehicle?.speed ?? 0) : 0;
  }

  /* ---------------------------------------------------------------- Frame */
  update(dt: number) {
    const g = this.g;
    const cam = g.camera.position;
    // The lights die with a few flickers.
    if (this.flickerT >= 0) {
      this.flickerT += dt;
      const on = this.flickerT < 1.2 && Math.sin(this.flickerT * 37) * Math.sin(this.flickerT * 13) > 0.1;
      this.setLights(on);
      if (this.flickerT >= 1.2) {
        this.flickerT = -1;
        this.setLights(false);
      }
    }
    // Generator hum
    const dGen = cam.distanceTo(this.genPos);
    g.audio.setEngine('generator', this.power ? Math.min(0.5, 6 / (dGen + 4)) * (g.sheltered ? 0.35 : 1) : 0, 30);
    // Snowmachine
    if (this.riding) {
      const v = g.player.vehicle!;
      const p = g.player.position;
      this.placeSled(p, v.heading, dt);
      g.audio.setEngine('sled', 0.55 + (Math.abs(v.speed) / SLED_MAX) * 0.45, 26 + Math.abs(v.speed) * 7);
      if (Math.abs(v.speed) > 3) g.emitWash(new THREE.Vector3(p.x, p.y + 2, p.z), Math.abs(v.speed) * 0.6);
      const th = landmark('trailhead');
      if (Math.hypot(p.x - th.x, p.z - th.z) < th.triggerRadius + 2) this.m.finishRide();
    } else if (this.sled.running) {
      g.audio.setEngine('sled', Math.min(0.6, 5 / (cam.distanceTo(this.sledGroup.position) + 3)), 24);
    }
  }

  private placeSled(p: THREE.Vector3, heading: number, dt: number) {
    const S = this.sledGroup;
    // The rider (the player's position) sits on the seat, about 0.65 m behind the machine's centre.
    S.position.set(p.x - Math.sin(heading) * 0.65, 0, p.z - Math.cos(heading) * 0.65);
    S.position.y = this.g.world.hf.height(S.position.x, S.position.z);
    const n = this.g.world.hf.normal(S.position.x, S.position.z);
    const target = new THREE.Quaternion().setFromUnitVectors(UP, n).multiply(new THREE.Quaternion().setFromAxisAngle(UP, heading));
    S.quaternion.slerp(target, 1 - Math.exp(-8 * dt));
  }

  /** Ending: keep riding west down the trail for a few seconds (camera at the rider's eye). */
  outro(dt: number) {
    const g = this.g;
    const v = g.player.vehicle;
    const heading = v?.heading ?? this.sledHeading;
    const p = g.player.position;
    p.x += -Math.sin(heading) * SLED_MAX * dt;
    p.z += -Math.cos(heading) * SLED_MAX * dt;
    p.y = g.world.hf.height(p.x, p.z);
    this.placeSled(p, heading, dt);
    g.camera.position.set(p.x, p.y + 1.3, p.z);
    g.audio.setEngine('sled', 1, 26 + SLED_MAX * 7);
  }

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
}
