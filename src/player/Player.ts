/**
 * First-person character controller: smooth acceleration, gravity, jumping,
 * crouching, sprint stamina, slope limits, water wading, terrain and object
 * collision, camera smoothing and optional head bob.
 */
import * as THREE from 'three';
import type { Input } from './Input';
import type { HeightField, Surface } from '../world/Terrain';
import type { CollisionWorld } from '../physics/Collision';
import { clamp, lerp } from '../core/Noise';

export interface MoveModifiers {
  speedMul: number;
  canSprint: boolean;
}

export class Player {
  readonly position = new THREE.Vector3();
  readonly velocity = new THREE.Vector3();
  yaw = 0;
  pitch = 0;
  /** Mouse look scale (lowered while looking through the rifle scope). */
  lookScale = 1;
  /** Extra view rotation (rifle sway and recoil), radians: not part of where the player faces. */
  readonly viewOffset = { pitch: 0, yaw: 0 };
  onGround = true;
  crouching = false;
  sprinting = false;
  moving = false;
  eyeHeight = 1.65;
  radius = 0.35;
  surface: Surface = 'litter';
  platformTag: string | null = null;
  waterDepth = 0;
  /** Distance walked (m), for the report. */
  distance = 0;
  private bobPhase = 0;
  /** Walk cycle phase (for the first-person hands). */
  get stridePhase() {
    return this.bobPhase;
  }
  private bob = new THREE.Vector3();
  private smoothedEye = 1.65;
  private landingDip = 0;
  private lastFootstep = 0;
  /** Called with (surface, intensity) on each footstep. */
  onFootstep: (s: Surface, intensity: number) => void = () => {};
  onLand: (fallSpeed: number) => void = () => {};
  enabled = true;
  /** Riding the snowmachine: forward speed (m/s) and the machine's heading (same convention as yaw). */
  vehicle: { speed: number; heading: number; maxSpeed: number } | null = null;
  /** Horizontal push from river current (m/s). */
  current = new THREE.Vector2();
  fallVelocity = 0;
  /** Water surface lookup (includes river rise); defaults to the heightfield. */
  waterAt: (x: number, z: number) => number | null = (x, z) => this.hf.water(x, z);

  constructor(private hf: HeightField, private col: CollisionWorld) {}

  spawn(x: number, z: number, yaw: number) {
    this.position.set(x, this.groundAt(x, z, 1e4).y, z);
    this.velocity.set(0, 0, 0);
    this.yaw = yaw;
    this.pitch = 0;
    this.onGround = true;
    this.distance = 0;
    this.smoothedEye = this.eyeHeight;
  }

  groundAt(x: number, z: number, maxY: number): { y: number; platform: string | null } {
    const t = this.hf.height(x, z);
    const p = this.col.platformHeight(x, z, maxY);
    if (p.y > t) return { y: p.y, platform: p.platform!.tag };
    return { y: t, platform: null };
  }

  update(dt: number, input: Input, mods: MoveModifiers, settings: { sensitivity: number; invertY: boolean; reducedMotion: boolean; headBob: number }) {
    if (!this.enabled) return;
    // Look
    const sens = 0.0022 * settings.sensitivity * this.lookScale;
    this.yaw -= input.mouseDX * sens;
    this.pitch -= input.mouseDY * sens * (settings.invertY ? -1 : 1);
    this.pitch = clamp(this.pitch, -1.45, 1.45);

    // Movement intent
    let fx = 0;
    let fz = 0;
    if (input.down('KeyW')) fz -= 1;
    if (input.down('KeyS')) fz += 1;
    if (input.down('KeyA')) fx -= 1;
    if (input.down('KeyD')) fx += 1;
    const len = Math.hypot(fx, fz);
    if (len > 0) {
      fx /= len;
      fz /= len;
    }
    const veh = this.vehicle;
    this.crouching = !veh && (input.down('KeyC') || input.down('ControlLeft'));
    const wantSprint = (input.down('ShiftLeft') || input.down('ShiftRight')) && fz < 0 && !this.crouching;
    this.sprinting = !veh && wantSprint && mods.canSprint && len > 0;
    const water = this.waterDepth;
    // A brisk walk on a packed trail with a pack, and a laboured run in snow boots.
    let speed = this.crouching ? 1.2 : this.sprinting ? 4.4 : 2.4;
    speed *= mods.speedMul;
    if (water > 0.1) speed *= clamp(1 - water * 0.55, 0.35, 1);
    if (this.surface === 'mud') speed *= 0.92;

    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    let wishX = (fx * cos + fz * sin) * speed;
    let wishZ = (-fx * sin + fz * cos) * speed;
    if (veh) {
      // Snowmachine: W/S throttle and brake, A/D steer. The view turns with the machine; the mouse looks around.
      const throttle = (input.down('KeyW') ? 1 : 0) - (input.down('KeyS') ? 1 : 0);
      const target = throttle > 0 ? veh.maxSpeed : throttle < 0 ? (veh.speed > 0.3 ? 0 : -2) : 0;
      const rate = throttle > 0 ? 0.6 : throttle < 0 ? 2.2 : 0.45;
      veh.speed = lerp(veh.speed, target, 1 - Math.exp(-rate * dt));
      if (water > 0.3) veh.speed *= 1 - Math.min(1, dt * 3);
      const steer = (input.down('KeyA') ? 1 : 0) - (input.down('KeyD') ? 1 : 0);
      const turn = steer * dt * 1.3 * clamp(Math.abs(veh.speed) / 3, 0, 1) * Math.sign(veh.speed || 1);
      veh.heading += turn;
      this.yaw += turn;
      wishX = -Math.sin(veh.heading) * veh.speed;
      wishZ = -Math.cos(veh.heading) * veh.speed;
    }
    const accel = this.onGround ? (len > 0 ? 10 : 12) : 1.5;
    const k = 1 - Math.exp(-accel * dt);
    this.velocity.x = lerp(this.velocity.x, wishX + this.current.x, k);
    this.velocity.z = lerp(this.velocity.z, wishZ + this.current.y, k);

    // Jump
    if (input.consume('Space') && this.onGround && water < 0.7 && !veh) {
      this.velocity.y = 4.6;
      this.onGround = false;
    }
    this.velocity.y -= 9.81 * dt;

    // Integrate horizontally with slope limit
    const ox = this.position.x;
    const oz = this.position.z;
    let nx = ox + this.velocity.x * dt;
    let nz = oz + this.velocity.z * dt;
    const feet = this.position.y;
    const curG = this.groundAt(ox, oz, feet + 0.5).y;
    const nextG = this.groundAt(nx, nz, feet + 0.5);
    const rise = nextG.y - curG;
    const run = Math.hypot(nx - ox, nz - oz);
    if (this.onGround && run > 1e-4 && nextG.platform === null) {
      const slope = rise / run;
      if (slope > 1.0) {
        // too steep uphill: slide along contour instead
        const n = this.hf.normal(nx, nz);
        const vx = this.velocity.x;
        const vz = this.velocity.z;
        const dot = vx * n.x + vz * n.z;
        if (dot < 0) {
          const hl = Math.hypot(n.x, n.z) || 1;
          this.velocity.x = vx - (dot * n.x) / (hl * hl);
          this.velocity.z = vz - (dot * n.z) / (hl * hl);
          nx = ox + this.velocity.x * dt;
          nz = oz + this.velocity.z * dt;
        }
      }
    }
    const height = this.crouching ? 1.1 : 1.75;
    const res = this.col.resolve(nx, nz, veh ? 0.6 : this.radius, feet + 0.4, feet + height);
    const wanted = Math.hypot(nx - ox, nz - oz);
    nx = res.x;
    nz = res.z;
    const moved = Math.hypot(nx - ox, nz - oz);
    // Hitting a tree or a wall stops the machine.
    if (veh && wanted > 0.02 && moved < wanted * 0.5) {
      veh.speed *= 0.3;
      this.velocity.x *= 0.3;
      this.velocity.z *= 0.3;
    }
    this.position.x = nx;
    this.position.z = nz;

    // Vertical
    let ny = this.position.y + this.velocity.y * dt;
    const g = this.groundAt(nx, nz, Math.max(this.position.y, ny) + 0.45);
    this.platformTag = g.platform;
    if (ny <= g.y + 0.001) {
      if (!this.onGround) {
        const fall = -this.velocity.y;
        this.landingDip = clamp(fall * 0.03, 0, 0.2);
        this.onLand(fall);
        if (fall > 2.5) this.onFootstep(this.surface, 1.2);
      }
      ny = g.y;
      this.velocity.y = 0;
      this.onGround = true;
    } else if (this.onGround && ny - g.y < 0.35 && this.velocity.y <= 0) {
      // stick to ground when walking downhill
      ny = g.y;
      this.velocity.y = 0;
    } else {
      this.onGround = false;
    }
    this.fallVelocity = this.onGround ? 0 : -this.velocity.y;
    this.position.y = ny;

    // Surface & water
    this.surface = g.platform ? (g.platform === 'hut' ? 'rock' : 'wood') : this.hf.surface(nx, nz);
    const wl = g.platform ? null : this.waterAt(nx, nz);
    this.waterDepth = wl !== null ? Math.max(0, wl - this.position.y) : 0;
    if (this.waterDepth > 0.05) this.surface = 'water';

    // Distance & footsteps
    this.moving = moved > 0.002 && this.onGround;
    if (this.onGround) this.distance += moved;
    const stepLen = this.sprinting ? 2.0 : this.crouching ? 0.9 : 1.45;
    if (this.moving && !veh) {
      this.bobPhase += (moved / stepLen) * Math.PI;
      if (this.bobPhase - this.lastFootstep > Math.PI) {
        this.lastFootstep = this.bobPhase;
        this.onFootstep(this.surface, this.sprinting ? 1 : this.crouching ? 0.35 : 0.65);
      }
    }

    // Head bob & eye height
    const targetEye = veh ? 1.3 : this.crouching ? 1.05 : this.eyeHeight;
    this.smoothedEye = lerp(this.smoothedEye, targetEye, 1 - Math.exp(-10 * dt));
    this.landingDip = lerp(this.landingDip, 0, 1 - Math.exp(-6 * dt));
    const bobAmt = settings.reducedMotion || veh ? 0 : settings.headBob * (this.sprinting ? 1 : 0.55) * (this.moving ? 1 : 0);
    const targetBob = new THREE.Vector3(Math.cos(this.bobPhase * 0.5) * 0.035 * bobAmt, Math.abs(Math.sin(this.bobPhase * 0.5)) * 0.05 * bobAmt, 0);
    this.bob.lerp(targetBob, 1 - Math.exp(-12 * dt));
  }

  applyCamera(cam: THREE.PerspectiveCamera) {
    cam.position.set(this.position.x, this.position.y + this.smoothedEye - this.landingDip, this.position.z);
    cam.rotation.set(clamp(this.pitch + this.viewOffset.pitch, -1.5, 1.5), this.yaw + this.viewOffset.yaw, 0, 'YXZ');
    // bob in camera space
    const right = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    cam.position.addScaledVector(right, this.bob.x);
    cam.position.y += this.bob.y;
  }

  forward(out = new THREE.Vector3()): THREE.Vector3 {
    return out.set(-Math.sin(this.yaw) * Math.cos(this.pitch), Math.sin(this.pitch), -Math.cos(this.yaw) * Math.cos(this.pitch));
  }

  /** Compass heading in degrees (0 = north). */
  heading(): number {
    // forward = (-sin yaw, -cos yaw) in (x,z); bearing = atan2(x, -z)
    const b = (Math.atan2(-Math.sin(this.yaw), Math.cos(this.yaw)) * 180) / Math.PI;
    return (b + 360) % 360;
  }
}
