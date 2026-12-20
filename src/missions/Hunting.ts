/**
 * The station rifle: carrying it ready, loading, aiming through the scope,
 * the shot, and what it hits. Also the carcasses of animals shot, and
 * butchering them for meat.
 *
 * Real guidance this follows (see SOURCES.md): the four firearm safety rules
 * and "never shoot at a movement or a sound" (ADF&G hunter education), shot
 * placement behind the front shoulder and most hunters keeping shots under
 * 200 yards (ADF&G), keeping a rifle free of oil in extreme cold and out of
 * the warm cabin overnight (ADF&G firearm maintenance), and never eating game
 * raw. How the rifle sways, how long loading takes and how animals take a hit
 * are game values.
 */
import * as THREE from 'three';
import type { Game } from '../core/Game';
import type { Mission } from './Mission';
import type { Animal } from './Wildlife';
import { RIFLE } from '../world/ItemModels';
import { GAME_MINUTES_PER_SECOND } from '../environment/Environment';

export const MAG_SIZE = 4;
/** Rounds in the part-box on the cabin shelf. */
export const AMMO_FOUND = 8;
/** Farthest a shot is traced (m). ADF&G advises most hunters to keep shots under 200 yards (183 m). */
export const MAX_RANGE = 300;
/** Field of view through the scope (degrees): about 6× over the normal view. */
const SCOPE_FOV = 11;

export type HitZone = 'vital' | 'body';

interface Carcass {
  animal: Animal;
  /** Loads of meat left to cut. */
  loads: number;
}

const LOADS: Record<string, number> = { moose: 8, caribou: 3, grizzly: 6 };
const NAMES: Record<string, string> = { moose: 'moose', caribou: 'caribou', grizzly: 'grizzly' };

export class Hunting {
  /** Rifle carried ready in both hands. */
  carried = false;
  /** Rounds in the magazine. */
  mag = 0;
  /** 0 carried low, 1 at the shoulder looking through the scope. */
  aim = 0;
  recoil = 0;
  shots = 0;
  private cycleT = 0;
  private loadT = -1;
  private t = 0;
  /** Seconds of breath held (Shift while aiming), and how winded that has left you. */
  private held = 0;
  private winded = 0;
  /** Hours the rifle has spent in the heated cabin since it was last in the cold. */
  private warmHours = 0;
  /** Condensation from the warm cabin has frozen in the action. */
  private iced = false;
  readonly flash: THREE.PointLight;
  private puffs: { mesh: THREE.Mesh; t: number }[] = [];
  private carcasses: Carcass[] = [];
  private told = { carry: false, range: false, safe: false, iced: false };
  /** Seconds the player has stood still (the rifle comes up after a moment). */
  private stillT = 0;

  constructor(private g: Game, private m: Mission) {
    this.flash = g.borrowPointLight(0xffc27a, 14, 2);
  }

  /** Looking through the scope: the hands and rifle are hidden behind the scope view. */
  get scoped(): boolean {
    return this.carried && this.aim > 0.45;
  }

  /** How far the scope view has faded in (0..1). */
  get scopeView(): number {
    return this.carried ? Math.max(0, Math.min(1, (this.aim - 0.45) / 0.15)) : 0;
  }

  /** Mouse look scale: slower through the scope, so small corrections are possible. */
  lookScale(fov: number): number {
    const z = this.zoom();
    return 1 + (SCOPE_FOV / fov - 1) * z;
  }

  /** Camera field of view with the scope's zoom. */
  fov(base: number): number {
    return base + (SCOPE_FOV - base) * this.zoom();
  }

  private zoom() {
    const k = Math.max(0, Math.min(1, (this.aim - 0.5) / 0.5));
    return k * k * (3 - 2 * k);
  }

  /** Hotbar: raise the rifle to carry it ready, or sling it again. */
  toggle(): string | null {
    const g = this.g;
    if (!g.inventory.has('rifle')) return null;
    this.carried = !this.carried;
    this.loadT = -1;
    if (!this.carried) return 'Rifle slung on your back.';
    if (!this.told.carry) {
      this.told.carry = true;
      this.m.thought('Treat every gun as loaded. Muzzle in a safe direction, finger off the trigger until I am ready to shoot.', 6000);
    }
    const ammo = g.inventory.count('ammo');
    if (this.mag === 0) return ammo > 0 ? `Rifle ready, but unloaded. Press R to load (${ammo} cartridge${ammo === 1 ? '' : 's'}).` : 'Rifle ready, but unloaded, and you have no cartridges.';
    return `Rifle in hand · ${this.mag} in the magazine · stand still and it comes up: aim with the mouse or trackpad, E to shoot`;
  }

  /** Per frame while playing. */
  update(dt: number) {
    const g = this.g;
    const inv = g.inventory;
    const input = g.input;
    this.t += dt;
    this.updatePuffs(dt);
    this.flash.intensity = Math.max(0, this.flash.intensity - dt * 900);
    // The rifle in the warm cabin collects condensation, which freezes in the cold.
    if (inv.has('rifle')) {
      const warm = g.sheltered && g.shelterName === 'cabin' && this.m.stoveLit;
      if (warm) this.warmHours += (dt * GAME_MINUTES_PER_SECOND) / 60;
      else if (!g.sheltered && this.warmHours > 3) {
        this.iced = true;
        this.warmHours = 0;
      } else if (!g.sheltered) this.warmHours = Math.max(0, this.warmHours - (dt * GAME_MINUTES_PER_SECOND) / 60);
    }
    if (this.carried && !inv.has('rifle')) this.carried = false;
    if (!this.carried) {
      this.aim = Math.max(0, this.aim - dt / 0.25);
      this.relax(dt);
      return;
    }
    // Loading: one round at a time into the magazine; slower in mittens.
    if (input.consume('KeyR')) this.startLoad();
    if (this.loadT >= 0) {
      this.loadT -= dt;
      if (this.loadT <= 0) {
        if (this.mag < MAG_SIZE && inv.count('ammo') > 0) {
          inv.remove('ammo', 1, 'used');
          this.mag++;
          g.audio.loadRound();
        }
        if (this.mag < MAG_SIZE && inv.count('ammo') > 0) this.loadT = this.roundTime();
        else {
          this.loadT = -1;
          g.audio.bolt();
          g.hud.notify(`Loaded · ${this.mag} in the magazine · ${inv.count('ammo')} spare`);
        }
      }
    }
    // In hand, the rifle is carried low while you move and comes up to the shoulder on
    // its own once you stand still (the mouse or trackpad aims it, E fires), so nothing
    // has to be held down to aim. It comes down to load and while the hands are busy.
    // Shift while scoped holds the breath. The right button still raises it at any time.
    this.stillT = g.player.moving ? 0 : this.stillT + dt;
    const want = (this.stillT > 0.25 || input.down('MouseRight')) && !g.player.sprinting && this.loadT < 0 && !g.hands.busy;
    const shift = input.down('ShiftLeft') || input.down('ShiftRight');
    this.aim = Math.max(0, Math.min(1, this.aim + (want ? dt / 0.4 : -dt / 0.25)));
    this.cycleT = Math.max(0, this.cycleT - dt);
    this.recoil = Math.max(0, this.recoil - dt * 3.5);

    // Holding the breath (Shift while aiming) steadies the rifle for a few seconds.
    const holding = this.scoped && shift && this.winded <= 0;
    if (holding) {
      this.held += dt;
      if (this.held > 5) {
        this.winded = 4;
        this.held = 0;
        g.audio.breath(0.6);
      }
    } else {
      if (this.held > 0.5) this.winded = Math.max(this.winded, this.held * 0.5);
      this.held = 0;
      this.winded = Math.max(0, this.winded - dt);
    }
    this.applySway(holding);

    if (input.consume('MouseLeft')) this.pull();
  }

  /** E with the rifle in hand (and no interaction in focus): pull the trigger. */
  trigger() {
    if (this.carried) this.pull();
  }

  private relax(dt: number) {
    const v = this.g.player.viewOffset;
    v.pitch *= Math.exp(-8 * dt);
    v.yaw *= Math.exp(-8 * dt);
    this.recoil = Math.max(0, this.recoil - dt * 3.5);
  }

  private roundTime() {
    const wear = this.g.inventory.handwear();
    return wear === 'mittens' ? 1.3 : this.g.survival.frost > 40 ? 1.1 : 0.7;
  }

  private startLoad() {
    const g = this.g;
    if (this.iced) {
      // Working the bolt hard breaks the ice loose.
      this.iced = false;
      g.audio.bolt();
      g.hud.notify('You force the stiff bolt back and forth until the ice in the action breaks loose.', 'info', 4500);
      return;
    }
    if (this.mag >= MAG_SIZE) return void g.hud.notify('The magazine is full.');
    if (g.inventory.count('ammo') <= 0) return void g.hud.notify('No cartridges left.', 'alert');
    this.aim = 0;
    this.loadT = this.roundTime();
  }

  /**
   * Sway of the rifle at the shoulder: a slow figure of eight from breathing
   * and the pulse, larger when cold, winded, moving or in mittens. Applied to
   * the view, so the shot goes where the crosshair is.
   */
  private applySway(holding: boolean) {
    const g = this.g;
    const s = g.survival;
    const cold = Math.max(0, Math.min(1, (50 - s.warmth) / 35));
    const tired = Math.max(0, Math.min(1, (60 - s.stamina) / 60));
    let amp = 0.0022 * (1 + cold * 2.2 + tired * 1.6 + this.winded * 0.35);
    if (g.inventory.handwear() === 'mittens') amp *= 1.35;
    if (g.player.moving) amp *= 3;
    if (g.player.crouching) amp *= 0.6;
    if (holding) amp *= 0.3;
    amp *= this.aim;
    const t = this.t;
    const pulse = Math.pow(Math.max(0, Math.sin(t * (6 + tired * 4))), 12) * 0.35;
    const v = g.player.viewOffset;
    v.yaw = amp * (Math.sin(t * 0.83) + 0.45 * Math.sin(t * 2.17 + 1.3) + (cold * 0.6) * Math.sin(t * 13 + 0.4));
    v.pitch = amp * (0.75 * Math.sin(t * 1.27 + 2) + 0.35 * Math.sin(t * 3.1) + pulse) + this.recoil * this.recoil * 0.06;
  }

  /** Trigger pull. */
  private pull() {
    const g = this.g;
    if (this.loadT >= 0 || this.cycleT > 0) return;
    if (this.aim < 0.8) {
      g.hud.notify('The rifle is not at your shoulder yet: stand still and let it come up. Be sure of your target.', 'info', 3500);
      return;
    }
    if (this.mag <= 0) {
      g.audio.dryFire();
      g.hud.notify(g.inventory.count('ammo') > 0 ? 'Click. Empty: press R to load.' : 'Click. Empty, and no cartridges left.', 'alert');
      this.cycleT = 0.4;
      return;
    }
    if (this.iced) {
      g.audio.dryFire();
      this.cycleT = 0.6;
      if (!this.told.iced) {
        this.told.iced = true;
        this.m.thought('Nothing. Ice in the action: the rifle sweated in the warm cabin and it froze out here. Press R to work the bolt free. Leave it somewhere cold overnight.', 8000);
      } else g.hud.notify('Click. Iced up again: press R to work the bolt.', 'alert');
      return;
    }
    this.mag--;
    this.shots++;
    this.cycleT = 1.15;
    this.recoil = 1;
    g.audio.gunshot();
    window.setTimeout(() => g.audio.bolt(), 520);
    // Muzzle flash, in the world, at the muzzle.
    const cam = g.camera;
    const dir = cam.getWorldDirection(new THREE.Vector3());
    this.flash.position.copy(cam.position).addScaledVector(dir, 1.1);
    this.flash.intensity = 120;
    const hit = this.trace(cam.position.clone(), dir);
    this.m.wild.onShot(cam.position, hit?.animal ?? null);
    if (hit?.animal) {
      this.m.wild.hit(hit.animal, hit.zone!, hit.dist);
      if (hit.dist > 183 && !this.told.range) {
        this.told.range = true;
        this.m.thought('That was a long shot. Closer is surer: most hunters should keep shots under 200 yards.', 5500);
      }
    } else if (hit) this.puff(hit.point, hit.what === 'tree' ? 0x6a5236 : 0xffffff);
  }

  /** What the bullet meets first: the snow, a trunk or an animal. */
  private trace(o: THREE.Vector3, d: THREE.Vector3): { dist: number; point: THREE.Vector3; what: 'ground' | 'tree' | 'animal'; animal?: Animal; zone?: HitZone } | null {
    const g = this.g;
    const hf = g.world.hf;
    let best: { dist: number; point: THREE.Vector3; what: 'ground' | 'tree' | 'animal'; animal?: Animal; zone?: HitZone } | null = null;
    // Terrain: march, then refine.
    let prev = 0;
    for (let t = 0.5; t <= MAX_RANGE; t += 1) {
      const p = o.clone().addScaledVector(d, t);
      if (p.y < hf.height(p.x, p.z)) {
        let lo = prev;
        let hi = t;
        for (let i = 0; i < 12; i++) {
          const mid = (lo + hi) / 2;
          const q = o.clone().addScaledVector(d, mid);
          if (q.y < hf.height(q.x, q.z)) hi = mid;
          else lo = mid;
        }
        best = { dist: hi, point: o.clone().addScaledVector(d, hi), what: 'ground' };
        break;
      }
      prev = t;
    }
    const limit = best?.dist ?? MAX_RANGE;
    // Trunks along the line (2D ray against each trunk circle, below the crown top).
    const seen = new Set<object>();
    const h = Math.hypot(d.x, d.z) || 1e-6;
    for (let t = 0; t <= limit + 4; t += 4) {
      const p = o.clone().addScaledVector(d, t);
      for (const tr of this.m.bush.treesNear(p.x, p.z, 5)) {
        if (seen.has(tr)) continue;
        seen.add(tr);
        const r = Math.max(0.12, tr.radius * 0.6);
        // Solve |(o + d s) - c|² = r² in the ground plane.
        const fx = o.x - tr.x;
        const fz = o.z - tr.z;
        const a = d.x * d.x + d.z * d.z;
        const b = 2 * (fx * d.x + fz * d.z);
        const c = fx * fx + fz * fz - r * r;
        const disc = b * b - 4 * a * c;
        if (disc < 0 || h < 1e-5) continue;
        const s = (-b - Math.sqrt(disc)) / (2 * a);
        if (s <= 0.3 || s >= (best?.dist ?? limit)) continue;
        const y = o.y + d.y * s;
        if (y > tr.y + tr.height * 0.9) continue;
        best = { dist: s, point: o.clone().addScaledVector(d, s), what: 'tree' };
      }
    }
    // Animals: an ellipsoid for the body, a sphere for the heart and lungs.
    for (const a of this.m.wild.animals) {
      if (a.kind === 'hare' || a.dead) continue;
      const hz = this.m.wild.hitShape(a);
      if (!hz) continue;
      const tb = rayEllipsoid(o, d, hz.center, hz.axes, hz.half);
      if (tb === null || tb >= (best?.dist ?? limit)) continue;
      const tv = raySphere(o, d, hz.vital, hz.vitalR);
      best = { dist: tb, point: o.clone().addScaledVector(d, tb), what: 'animal', animal: a, zone: tv !== null ? 'vital' : 'body' };
    }
    return best;
  }

  private puff(at: THREE.Vector3, color: number) {
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.15, 8, 6), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.8, depthWrite: false }));
    mesh.position.copy(at);
    this.g.scene.add(mesh);
    this.puffs.push({ mesh, t: 0 });
  }

  private updatePuffs(dt: number) {
    for (let i = this.puffs.length - 1; i >= 0; i--) {
      const p = this.puffs[i];
      p.t += dt;
      p.mesh.scale.setScalar(1 + p.t * 6);
      p.mesh.position.y += dt * 0.4;
      (p.mesh.material as THREE.MeshBasicMaterial).opacity = Math.max(0, 0.8 - p.t * 0.9);
      if (p.t > 0.9) {
        p.mesh.removeFromParent();
        p.mesh.geometry.dispose();
        (p.mesh.material as THREE.Material).dispose();
        this.puffs.splice(i, 1);
      }
    }
  }

  /** Game time passed in one step (sleeping, timed work): a rifle kept in the heated cabin sweats. */
  passTime(hours: number) {
    const g = this.g;
    if (g.inventory.has('rifle') && g.sheltered && g.shelterName === 'cabin' && this.m.stoveLit) this.warmHours += hours;
  }

  /* --------------------------------------------------------------- Carcasses */
  /** Called by Wildlife when an animal has fallen: it can be butchered with the hatchet. */
  addCarcass(a: Animal, center: THREE.Vector3) {
    const g = this.g;
    const c: Carcass = { animal: a, loads: LOADS[a.kind] ?? 2 };
    this.carcasses.push(c);
    const name = NAMES[a.kind] ?? a.kind;
    const id = `carcass-${this.carcasses.length}`;
    g.interactions.add({
      id,
      position: center.clone(),
      radius: 1.3,
      reach: 3.2,
      enabled: () => c.loads > 0,
      prompt: () => {
        if (!g.inventory.has('axe')) return `Dead ${name}. You need the hatchet to butcher it.`;
        if (!g.inventory.hasRoomFor('meat')) return `Dead ${name}: ${g.inventory.noRoom('meat') === 'weight' ? 'too heavy to carry any meat with your load' : 'your pack is full'} (press Q to drop something)`;
        return `Butcher the ${name} with the hatchet (about 1 h) · ${c.loads} load${c.loads === 1 ? '' : 's'} of meat left`;
      },
      action: () => {
        if (!g.inventory.has('axe')) return void g.hud.notify('You need the hatchet to cut it up.');
        if (!g.inventory.hasRoomFor('meat')) return void g.hud.notify(this.m.packFullText('meat'), 'alert', 5000);
        this.m.bush.timedWork(this.m.fineWork(60), () => {
          const n = Math.min(2, c.loads);
          c.loads -= n;
          this.m.give('meat', n, 'butchered');
          // With the last of the meat cut, what is left is covered over with snow.
          if (c.loads === 0) this.m.wild.coverCarcass(a);
          g.hud.notify(`${n} load${n === 1 ? '' : 's'} of raw meat (${(n * 2.5).toFixed(1)} kg). Cook it through before eating.${c.loads ? ` ${c.loads} left on the carcass.` : ''}`, 'info', 5500);
          if (a.kind === 'grizzly' && !this.m.flags.dlpTold) {
            this.m.flags.dlpTold = true;
            this.m.thought('In Alaska, a bear killed in defense of life has to be reported to the state, and its hide and skull handed in.', 6500);
          }
          // The legal side (ADF&G 2026-2027 hunting regulations; 5 AAC 92.220 and 92.400: see SOURCES.md).
          if ((a.kind === 'moose' || a.kind === 'caribou') && !this.m.flags.lawTold) {
            this.m.flags.lawTold = true;
            this.m.thought('Outside a real emergency, hunting this takes a license, an open season and room in the bag limit, and all the edible meat must be packed out. Wasting it is a serious offense.', 8000);
          }
        });
      },
    });
  }
}

/** Distance along a ray to an oriented ellipsoid, or null. `axes` are its unit axes; `half` its radii along them. */
export function rayEllipsoid(o: THREE.Vector3, d: THREE.Vector3, c: THREE.Vector3, axes: [THREE.Vector3, THREE.Vector3, THREE.Vector3], half: THREE.Vector3): number | null {
  const oc = o.clone().sub(c);
  const ol = new THREE.Vector3(oc.dot(axes[0]) / half.x, oc.dot(axes[1]) / half.y, oc.dot(axes[2]) / half.z);
  const dl = new THREE.Vector3(d.dot(axes[0]) / half.x, d.dot(axes[1]) / half.y, d.dot(axes[2]) / half.z);
  const a = dl.dot(dl);
  const b = 2 * ol.dot(dl);
  const cc = ol.dot(ol) - 1;
  const disc = b * b - 4 * a * cc;
  if (disc < 0) return null;
  const t = (-b - Math.sqrt(disc)) / (2 * a);
  return t > 0 ? t : null;
}

export function raySphere(o: THREE.Vector3, d: THREE.Vector3, c: THREE.Vector3, r: number): number | null {
  const oc = o.clone().sub(c);
  const b = oc.dot(d);
  const cc = oc.dot(oc) - r * r;
  const disc = b * b - cc;
  if (disc < 0) return null;
  const t = -b - Math.sqrt(disc);
  return t > 0 ? t : null;
}

export { RIFLE };
