/**
 * Interconnected winter survival model. All values are simplified gameplay
 * abstractions on a 0–100 scale, not medical or physiological predictions.
 *
 *  - Body heat ("warmth"): lost faster the colder the effective temperature
 *    (wind chill outdoors, room temperature indoors) and the less insulation
 *    you have. Wet clothing keeps only about a third of its insulation.
 *    Recovered by activity, a heated shelter, the stove, the emergency
 *    blanket and hand warmers.
 *  - Wetness: snow melting on you, wading, deep snow in your boots and sweat
 *    from hard effort. Dries only by the stove or slowly in a heated room.
 *  - Frostbite risk ("frost"): rises with severe wind chill on exposed skin
 *    (bare hands or no hat raise it sharply; gloves protect less than
 *    mittens); falls out of the wind.
 *  - Carbon monoxide ("co"): builds while an unvented stove burns in an
 *    enclosed space; clears in fresh air.
 *  - Energy & hydration: drain slowly; faster with effort, deep snow and cold.
 *  - Stamina: spent by sprinting, deep snow and water; regenerates with rest.
 *  - Health: damaged by falls, severe cold, frostbite, carbon monoxide and
 *    depletion; regenerates slowly when other needs are met.
 */
import { clamp, lerp } from '../core/Noise';

export interface SurvivalInputs {
  dt: number;
  moving: boolean;
  sprinting: boolean;
  waterDepth: number;
  /** Walking in deep, unpacked snow off the trail. */
  deepSnow: boolean;
  /** Inside a building (out of wind and snow). */
  sheltered: boolean;
  /** How warm the room is from a stove, 0 (unheated) … 1 (well heated). */
  heated: number;
  nearStove: boolean;
  /** Heat from an open campfire reaching you, 0 (none) … 1 (right beside a good fire, out of the wind). */
  campfire?: number;
  blanket: boolean;
  handwarmer: boolean;
  /** Clothing insulation 0..1 before wetness. */
  insulation: number;
  hat: boolean;
  hands: 'bare' | 'gloves' | 'mittens';
  /** Water-resistant outer shell (sheds falling snow). */
  shell: boolean;
  /** 0..1 strength of an unvented combustion source in the same enclosed space. */
  coSource: number;
  exposure: { airC: number; windChillC: number; snow: number };
  overloaded: boolean;
}

export class Survival {
  health = 100;
  energy = 80;
  hydration = 70;
  stamina = 100;
  warmth = 82;
  wetness = 8;
  frost = 0;
  co = 0;
  /** Seconds the player has been in a "dangerously cold" state. */
  coldTime = 0;
  /** Last effective temperature (°C) the body was exposed to. */
  effectiveC = 0;
  /** Pending delayed effects (e.g. untreated water). */
  private pending: { at: number; fn: () => void }[] = [];
  private t = 0;
  /** Last cause of significant health loss. */
  lastDamageCause = '';
  /** Exhaustion lockout after stamina hits zero. */
  exhausted = false;

  reset() {
    Object.assign(this, { health: 100, energy: 80, hydration: 70, stamina: 100, warmth: 82, wetness: 8, frost: 0, co: 0, coldTime: 0, t: 0, exhausted: false, lastDamageCause: '', effectiveC: 0 });
    this.pending = [];
  }

  schedule(delaySeconds: number, fn: () => void) {
    this.pending.push({ at: this.t + delaySeconds, fn });
  }

  damage(amount: number, cause: string) {
    this.health = clamp(this.health - amount, 0, 100);
    this.lastDamageCause = cause;
  }

  /** Clothing insulation after wetness and the emergency blanket. */
  static effectiveInsulation(insulation: number, wetness: number, blanket: boolean): number {
    let ins = insulation * (1 - 0.65 * (wetness / 100));
    if (blanket) ins += 0.2;
    return clamp(ins, 0, 0.95);
  }

  /** Effective temperature the body feels: wind chill outdoors, room temperature indoors. */
  static effectiveTemp(i: Pick<SurvivalInputs, 'sheltered' | 'heated' | 'exposure'>): number {
    if (!i.sheltered) return i.exposure.windChillC;
    const unheated = i.exposure.airC + 7; // out of the wind, some retained heat
    return lerp(unheated, 15, clamp(i.heated, 0, 1));
  }

  /**
   * Cold stress 0..1.8 from an effective temperature. Tuned for Alaskan winter
   * air (wind chill around −25 to −40 °C): a game balance curve, not physiology.
   */
  static coldStress(effC: number): number {
    return clamp((-9 - effC) / 24, 0, 1.8);
  }

  update(i: SurvivalInputs) {
    const dt = i.dt;
    this.t += dt;
    for (const p of [...this.pending]) {
      if (p.at <= this.t) {
        p.fn();
        this.pending.splice(this.pending.indexOf(p), 1);
      }
    }
    const exert = i.sprinting ? 1 : i.moving ? 0.35 : 0;
    const deep = i.deepSnow && i.moving;
    const effC = Survival.effectiveTemp(i);
    this.effectiveC = effC;
    const stress = Survival.coldStress(effC);

    // Stamina
    if (i.sprinting || i.waterDepth > 0.5 || deep) {
      const drain = (i.sprinting ? 16 : 0) + (deep ? 5 : 0) + (i.waterDepth > 0.5 ? 6 : 0);
      this.stamina -= dt * drain * (i.overloaded ? 1.4 : 1);
    } else {
      const regen = 14 * (this.energy > 20 ? 1 : 0.5) * (this.warmth > 35 ? 1 : 0.6) * (i.moving ? 0.6 : 1);
      this.stamina += dt * regen;
    }
    this.stamina = clamp(this.stamina, 0, 100);
    if (this.stamina <= 0) this.exhausted = true;
    if (this.exhausted && this.stamina > 35) this.exhausted = false;

    // Energy & hydration: the body burns fuel to stay warm.
    this.energy = clamp(this.energy - dt * (0.045 + exert * 0.06 + (deep ? 0.07 : 0) + stress * 0.03), 0, 100);
    this.hydration = clamp(this.hydration - dt * (0.05 + exert * 0.05), 0, 100);

    // Wetness
    const snowIn = i.sheltered ? 0 : i.exposure.snow * (i.shell ? 0.05 : 0.2);
    const waterIn = i.waterDepth > 0.05 ? 8 + i.waterDepth * 30 : 0;
    const bootSnow = deep ? 0.12 : 0;
    const ins0 = i.insulation;
    const sweat = i.sprinting && this.warmth > 55 ? 0.35 + ins0 * 0.4 : 0;
    const fire = i.campfire ?? 0;
    const dry = (i.nearStove ? 3.5 : i.sheltered ? 0.15 + i.heated * 0.6 : 0) + fire * 2.2;
    const wetCap = i.waterDepth > 0.9 ? 100 : i.waterDepth > 0.05 ? 55 + i.waterDepth * 50 : 100;
    this.wetness = clamp(this.wetness + dt * (snowIn + waterIn + bootSnow + sweat - dry), 0, Math.max(wetCap, Math.min(this.wetness, 100)));

    // Body heat
    const ins = Survival.effectiveInsulation(i.insulation, this.wetness, i.blanket);
    // Running low on food: less fuel to make heat with (game values).
    const hungry = clamp((35 - this.energy) / 35, 0, 1);
    let loss = stress * (1 - ins) * (1 + hungry * 0.35);
    if (i.waterDepth > 0.05) loss += 1.6 + i.waterDepth * 2.4;
    const gain = 0.06 * (1 - hungry * 0.6) + exert * 0.42 * (1 - hungry * 0.4) + (i.nearStove ? 2.2 : 0) + fire * 1.8 + (i.sheltered ? i.heated * 0.8 : 0) + (i.handwarmer ? 0.25 : 0) + (i.blanket ? 0.12 : 0);
    // The body does not overheat in this model: gains taper off near the top.
    const net = gain * (this.warmth > 85 ? 0.3 : 1) - loss;
    this.warmth = clamp(this.warmth + dt * net, 0, 100);

    // Frostbite risk on exposed skin
    const exposed = 0.1 + (i.hands === 'mittens' ? 0.12 : i.hands === 'gloves' ? 0.2 : 0.6) + (i.hat ? 0.08 : 0.35);
    const frostDrive = i.sheltered ? 0 : Math.max(0, (-25 - i.exposure.windChillC) / 12) * exposed * 0.8;
    if (frostDrive > 0 && !i.handwarmer) this.frost += dt * frostDrive;
    else this.frost -= dt * (i.sheltered || i.handwarmer ? 1.2 : 0.5);
    this.frost = clamp(this.frost, 0, 100);

    // Carbon monoxide
    if (i.coSource > 0 && i.sheltered) this.co += dt * i.coSource * 3;
    else this.co -= dt * (i.sheltered ? 0.6 : 4);
    this.co = clamp(this.co, 0, 100);

    // Health
    if (this.warmth < 25) {
      this.coldTime += dt;
      this.damage(dt * (0.9 - this.warmth * 0.025), 'hypothermia (simulated)');
    } else this.coldTime = Math.max(0, this.coldTime - dt * 2);
    if (this.frost >= 100) this.damage(dt * 0.25, 'frostbite (simulated)');
    if (this.co > 85) this.damage(dt * 0.4, 'carbon monoxide poisoning (simulated)');
    if (this.hydration <= 0) this.damage(dt * 0.35, 'dehydration (simulated)');
    if (this.energy <= 0) this.damage(dt * 0.25, 'exhaustion (simulated)');
    const ok = this.warmth > 45 && this.hydration > 25 && this.energy > 25 && this.frost < 60 && this.co < 30;
    if (this.health > 0 && ok && this.health < 100) this.health = clamp(this.health + dt * 0.08, 0, 100);
  }

  /** Movement penalty from condition and terrain. */
  /** Plain data for a checkpoint (scheduled after-effects are not kept). */
  snapshot() {
    const { health, energy, hydration, stamina, warmth, wetness, frost, co, coldTime, lastDamageCause, exhausted } = this;
    return { health, energy, hydration, stamina, warmth, wetness, frost, co, coldTime, lastDamageCause, exhausted };
  }

  restore(s: ReturnType<Survival['snapshot']>) {
    Object.assign(this, s);
  }

  speedMultiplier(overloaded: boolean, deepSnow = false, load = 0): number {
    let m = 1;
    if (deepSnow) m *= 0.68;
    if (this.health < 35) m *= 0.8;
    if (this.warmth < 25) m *= 0.85;
    if (this.energy < 10) m *= 0.85;
    if (this.co > 60) m *= 0.8;
    // Heavier loads slow you more: about 0.9 just over the comfortable load, 0.7 at the most you can carry.
    if (overloaded) m *= 0.9 - 0.2 * load;
    return m;
  }

  canSprint(): boolean {
    return !this.exhausted && this.stamina > 2 && this.warmth > 15 && this.co < 60;
  }
}
