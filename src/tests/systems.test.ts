import { describe, expect, it } from 'vitest';
import { EventBus } from '../core/EventBus';
import { Random, parseSeedLabel, seedLabel } from '../core/Random';
import { Noise2D } from '../core/Noise';
import { Survival, type SurvivalInputs } from '../survival/Survival';
import { Inventory, PACK_SLOTS } from '../inventory/Inventory';
import { CARRY_CAPACITY, BASE_INSULATION, ITEMS, MAX_CARRY } from '../inventory/Items';
import { Environment, SUNRISE, SUNSET, windChillC } from '../environment/Environment';
import { Sky } from '../world/Sky';
import { LANDMARKS, TRAILS, riverSignedDistance, riverX, riverHalfWidth, BRIDGE_Z, FORD_Z, riverDepth } from '../world/Layout';

describe('Random / seeds', () => {
  it('is deterministic for a seed', () => {
    const a = new Random(1234);
    const b = new Random(1234);
    for (let i = 0; i < 100; i++) expect(a.next()).toBe(b.next());
  });

  it('round-trips seed labels', () => {
    for (const s of [1, 0x5eed2026, 4294967295, 1526115116]) expect(parseSeedLabel(seedLabel(s))).toBe(s);
    expect(parseSeedLabel('not a seed!')).toBeNull();
  });
});

describe('Noise2D', () => {
  it('is deterministic and bounded', () => {
    const a = new Noise2D(7);
    const b = new Noise2D(7);
    for (let i = 0; i < 200; i++) {
      const x = i * 0.37;
      const z = i * -0.91;
      expect(a.noise(x, z)).toBe(b.noise(x, z));
      expect(Math.abs(a.noise(x, z))).toBeLessThanOrEqual(1.0001);
    }
  });
});

const base = (over: Partial<SurvivalInputs> = {}): SurvivalInputs => ({
  dt: 1,
  moving: false,
  sprinting: false,
  waterDepth: 0,
  deepSnow: false,
  sheltered: false,
  heated: 0,
  nearStove: false,
  blanket: false,
  handwarmer: false,
  insulation: 0.75,
  hat: true,
  hands: 'mittens',
  shell: true,
  coSource: 0,
  exposure: { airC: -20, windChillC: -28, snow: 0 },
  overloaded: false,
  ...over,
});

describe('Survival model', () => {
  it('falling snow wets a player without a shell, but not a sheltered one', () => {
    const out = new Survival();
    const inn = new Survival();
    const storm = { airC: -10, windChillC: -22, snow: 1 };
    for (let i = 0; i < 200; i++) {
      out.update(base({ exposure: storm, shell: false }));
      inn.update(base({ exposure: storm, sheltered: true }));
    }
    expect(out.wetness).toBeGreaterThan(inn.wetness + 30);
  });

  it('a hungry body makes less heat and loses more in the cold', () => {
    const fed = new Survival();
    const hungry = new Survival();
    hungry.energy = 5;
    const cold = { airC: -25, windChillC: -32, snow: 0 };
    for (let i = 0; i < 120; i++) {
      fed.update(base({ exposure: cold, insulation: 0.6 }));
      hungry.update(base({ exposure: cold, insulation: 0.6 }));
    }
    expect(fed.warmth).toBeGreaterThan(hungry.warmth + 2);
  });

  it('cold burns energy faster than mild weather', () => {
    const mild = new Survival();
    const cold = new Survival();
    for (let i = 0; i < 200; i++) {
      mild.update(base({ exposure: { airC: -5, windChillC: -8, snow: 0 }, insulation: 0.6 }));
      cold.update(base({ exposure: { airC: -30, windChillC: -40, snow: 0 }, insulation: 0.6 }));
    }
    expect(mild.energy).toBeGreaterThan(cold.energy + 1);
  });

  it('a heated cabin keeps body heat up where an unheated one does not', () => {
    const cold = new Survival();
    const warm = new Survival();
    for (let i = 0; i < 120; i++) {
      cold.update(base({ sheltered: true, heated: 0, insulation: 0.42 }));
      warm.update(base({ sheltered: true, heated: 1, insulation: 0.42 }));
    }
    expect(warm.warmth).toBeGreaterThan(cold.warmth + 20);
  });

  it('more insulation means slower heat loss in wind chill', () => {
    const thin = new Survival();
    const thick = new Survival();
    for (let i = 0; i < 60; i++) {
      thin.update(base({ insulation: 0.42 }));
      thick.update(base({ insulation: 0.9 }));
    }
    expect(thick.warmth).toBeGreaterThan(thin.warmth);
  });

  it('bare hands and head raise frostbite risk in severe wind chill', () => {
    const bare = new Survival();
    const covered = new Survival();
    const bitter = { airC: -28, windChillC: -42, snow: 0.5 };
    for (let i = 0; i < 30; i++) {
      bare.update(base({ exposure: bitter, hat: false, hands: 'bare' }));
      covered.update(base({ exposure: bitter }));
    }
    expect(bare.frost).toBeGreaterThan(covered.frost * 2);
  });

  it('mittens protect fingers better than gloves', () => {
    const gloves = new Survival();
    const mittens = new Survival();
    const bitter = { airC: -28, windChillC: -42, snow: 0.5 };
    for (let i = 0; i < 30; i++) {
      gloves.update(base({ exposure: bitter, hands: 'gloves' }));
      mittens.update(base({ exposure: bitter, hands: 'mittens' }));
    }
    expect(gloves.frost).toBeGreaterThan(mittens.frost);
  });

  it('an unvented stove indoors builds carbon monoxide; fresh air clears it', () => {
    const s = new Survival();
    for (let i = 0; i < 30; i++) s.update(base({ sheltered: true, heated: 1, coSource: 1 }));
    expect(s.co).toBeGreaterThan(60);
    for (let i = 0; i < 30; i++) s.update(base());
    expect(s.co).toBe(0);
  });

  it('deep snow slows movement and drains stamina', () => {
    const s = new Survival();
    for (let i = 0; i < 5; i++) s.update(base({ moving: true, deepSnow: true }));
    expect(s.stamina).toBeLessThan(100);
    expect(s.speedMultiplier(false, true)).toBeLessThan(s.speedMultiplier(false, false));
  });

  it('wet players lose warmth faster than dry ones', () => {
    const wet = new Survival();
    const dry = new Survival();
    wet.wetness = 90;
    dry.wetness = 0;
    for (let i = 0; i < 60; i++) {
      wet.update(base());
      dry.update(base());
    }
    expect(wet.warmth).toBeLessThan(dry.warmth);
  });

  it('the stove warms and dries', () => {
    const s = new Survival();
    s.warmth = 30;
    s.wetness = 80;
    for (let i = 0; i < 25; i++) s.update(base({ nearStove: true, sheltered: true, heated: 1 }));
    expect(s.warmth).toBeGreaterThan(60);
    expect(s.wetness).toBeLessThan(10);
  });

  it('sprinting drains stamina and exhaustion locks sprint until recovered', () => {
    const s = new Survival();
    for (let i = 0; i < 8; i++) s.update(base({ sprinting: true, moving: true }));
    expect(s.stamina).toBe(0);
    expect(s.canSprint()).toBe(false);
    for (let i = 0; i < 5; i++) s.update(base());
    expect(s.canSprint()).toBe(true);
  });

  it('runs delayed effects at the scheduled time', () => {
    const s = new Survival();
    let fired = 0;
    s.schedule(3, () => fired++);
    s.update(base({ dt: 2 }));
    expect(fired).toBe(0);
    s.update(base({ dt: 1.5 }));
    expect(fired).toBe(1);
  });

  it('does not regenerate health once it reaches zero', () => {
    const s = new Survival();
    s.damage(100, 'a fall (simulated)');
    s.update(base({ sheltered: true, heated: 1 }));
    expect(s.health).toBe(0);
  });

  it('severe cold causes (simulated) health damage', () => {
    const s = new Survival();
    s.warmth = 10;
    s.update(base({ exposure: { airC: -15, windChillC: -30, snow: 1 }, insulation: 0.42 }));
    expect(s.health).toBeLessThan(100);
    expect(s.lastDamageCause).toContain('simulated');
  });
});

describe('Inventory', () => {
  it('adds, removes and reports events', () => {
    const bus = new EventBus();
    const events: string[] = [];
    bus.on('item:added', (e) => events.push(`+${e.itemId}`));
    bus.on('item:removed', (e) => events.push(`-${e.itemId}`));
    const inv = new Inventory(bus);
    inv.reset();
    inv.add('food', 2);
    expect(inv.count('food')).toBe(2);
    expect(inv.remove('food', 1, 'consumed')).toBe(true);
    expect(inv.remove('rope')).toBe(false);
    expect(events).toEqual(['+food', '-food']);
  });

  it('flashlight needs to be carried and drains while on', () => {
    const inv = new Inventory(new EventBus());
    inv.reset();
    expect(inv.toggleFlashlight()).toBe(false);
    inv.add('flashlight');
    expect(inv.toggleFlashlight()).toBe(true);
    const before = inv.flashlightCharge;
    inv.update(10);
    expect(inv.flashlightCharge).toBeLessThan(before);
  });

  it('a full pack of mission kit stays under carry capacity', () => {
    const inv = new Inventory(new EventBus());
    inv.reset();
    for (const id of ['flashlight', 'compass', 'map', 'fuse', 'rope', 'flare', 'firstaid', 'water']) expect(inv.add(id)).toBe(true);
    expect(inv.add('food', 5)).toBe(true);
    expect(inv.weight()).toBeLessThanOrEqual(CARRY_CAPACITY);
  });

  it('holds nine slots; stacks share one; worn clothing takes none', () => {
    const bus = new EventBus();
    const full: string[] = [];
    bus.on('inventory:full', (e) => full.push(e.itemId));
    const inv = new Inventory(bus);
    inv.reset();
    expect(inv.add('parka')).toBe(true);
    expect(inv.add('hat')).toBe(true);
    expect(inv.add('gloves')).toBe(true);
    expect(inv.slotsUsed()).toBe(0);
    const nine = ['flashlight', 'compass', 'map', 'fuse', 'rope', 'flare', 'firstaid', 'water', 'food'];
    for (const id of nine) expect(inv.add(id)).toBe(true);
    expect(inv.slotsUsed()).toBe(PACK_SLOTS);
    // A stack grows in its own slot; a new kind of item does not fit.
    expect(inv.add('food', 3)).toBe(true);
    expect(inv.count('food')).toBe(4);
    expect(inv.hasRoomFor('battery')).toBe(false);
    expect(inv.add('battery')).toBe(false);
    expect(inv.has('battery')).toBe(false);
    expect(full).toEqual(['battery']);
    // Mittens would go on and push the gloves into a slot: no room.
    expect(inv.add('mittens')).toBe(false);
    // Freeing a slot makes room again.
    inv.remove('rope', 1, 'dropped');
    expect(inv.add('battery')).toBe(true);
    expect(inv.slotsUsed()).toBe(PACK_SLOTS);
  });

  it('a stack only holds so much: six armloads of firewood take three slots', () => {
    const inv = new Inventory(new EventBus());
    inv.reset();
    inv.add('firewood', 2);
    expect(inv.slotsUsed()).toBe(1);
    inv.add('firewood', 1);
    expect(inv.slotsUsed()).toBe(2);
    expect(inv.slots().map((sl) => sl.n)).toEqual([2, 1]);
  });

  it('you cannot carry more than the weight limit', () => {
    const inv = new Inventory(new EventBus());
    inv.reset();
    inv.add('fuel', 1); // 9 kg on top of the 5.5 kg you arrive with
    inv.add('firewood', 2); // two armloads, 6 kg: 20.5 kg in all
    expect(inv.noRoom('fuel', 1)).toBe('weight'); // a second can would pass 25 kg
    expect(inv.add('fuel', 1)).toBe(false);
    expect(inv.count('fuel')).toBe(1);
    expect(inv.hasRoomFor('food', 1)).toBe(true);
    expect(inv.weight()).toBeLessThanOrEqual(MAX_CARRY);
    expect(inv.roomFor('firewood', 5)).toBe(Math.floor((MAX_CARRY - inv.weight()) / ITEMS.firewood.weight));
  });

  it('the rifle takes a slot, and cartridges and meat each stack in one', () => {
    const inv = new Inventory(new EventBus());
    inv.reset();
    inv.add('rifle');
    inv.add('ammo', 8);
    inv.add('meat', 2);
    expect(inv.slotsUsed()).toBe(3);
    expect(inv.count('meat')).toBe(2);
    // Raw meat is heavy: two loads take a good share of what you can carry.
    expect(ITEMS.meat.weight * 2).toBeGreaterThan(CARRY_CAPACITY * 0.3);
    expect(ITEMS.meat.useLabel).toBeUndefined(); // never eaten raw
    expect(ITEMS['cooked-meat'].useLabel).toBe('Eat');
  });

  it('a spare pair of gloves takes a slot until it is worn', () => {
    const inv = new Inventory(new EventBus());
    inv.reset();
    inv.add('gloves');
    expect(inv.slotsUsed()).toBe(0);
    inv.add('mittens'); // a newly found pair goes on; the gloves go in the pack
    expect(inv.handwear()).toBe('mittens');
    expect(inv.slotIds()).toEqual(['gloves']);
    inv.wearHands('gloves');
    expect(inv.slotIds()).toEqual(['mittens']);
  });
});

describe('Rifle shot geometry', () => {
  it('hits an animal body from the side and misses past it', async () => {
    const THREE = await import('three');
    const { rayEllipsoid, raySphere } = await import('../missions/Hunting');
    const axes: [InstanceType<typeof THREE.Vector3>, InstanceType<typeof THREE.Vector3>, InstanceType<typeof THREE.Vector3>] = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];
    const c = new THREE.Vector3(0, 1.4, 0);
    const half = new THREE.Vector3(0.33, 0.46, 0.86);
    const o = new THREE.Vector3(60, 1.4, 0);
    const dir = new THREE.Vector3(-1, 0, 0);
    expect(rayEllipsoid(o, dir, c, axes, half)).toBeCloseTo(60 - 0.33, 3);
    // Aimed 1 m behind its tail: a miss.
    expect(rayEllipsoid(new THREE.Vector3(60, 1.4, -1.9), dir, c, axes, half)).toBeNull();
    // The heart and lungs, behind the front shoulder.
    expect(raySphere(new THREE.Vector3(60, 1.32, 0.38), dir, new THREE.Vector3(0, 1.32, 0.38), 0.27)).toBeCloseTo(60 - 0.27, 3);
    // Behind the shooter: never a hit.
    expect(raySphere(o, dir.clone().negate(), new THREE.Vector3(0, 1.32, 0.38), 0.27)).toBeNull();
  });
});

describe('World layout', () => {
  it('landmarks are inside the playable area and not in the river', () => {
    for (const l of LANDMARKS) {
      expect(Math.abs(l.x)).toBeLessThan(200);
      expect(Math.abs(l.z)).toBeLessThan(200);
      if (l.id !== 'bridge' && l.id !== 'ford') expect(Math.abs(riverSignedDistance(l.x, l.z)), l.id).toBeGreaterThan(riverHalfWidth(l.z) + 5);
    }
  });

  it('the bridge and ford sit on the river, and the ford is shallower', () => {
    const bridge = LANDMARKS.find((l) => l.id === 'bridge')!;
    const ford = LANDMARKS.find((l) => l.id === 'ford')!;
    expect(bridge.x).toBeCloseTo(riverX(BRIDGE_Z));
    expect(ford.x).toBeCloseTo(riverX(FORD_Z));
    expect(riverDepth(FORD_Z)).toBeLessThan(riverDepth(BRIDGE_Z));
  });

  it('every trail starts and ends at a landmark', () => {
    const near = ([x, z]: [number, number]) => LANDMARKS.some((l) => Math.hypot(l.x - x, l.z - z) < 30);
    for (const t of TRAILS) {
      expect(t.points.length).toBeGreaterThanOrEqual(2);
      expect(near(t.points[0]), `${t.id} start`).toBe(true);
      expect(near(t.points[t.points.length - 1]), `${t.id} end`).toBe(true);
    }
  });
});

describe('Wind chill', () => {
  it('matches the NWS chart at sample points', () => {
    // NWS chart: 0 °F air at 15 mph = -19 °F wind chill; 20 °F at 10 mph = 9 °F.
    const f2c = (f: number) => ((f - 32) * 5) / 9;
    const mph = (v: number) => v * 1.609344;
    expect(windChillC(f2c(0), mph(15))).toBeCloseTo(f2c(-19), 0);
    expect(windChillC(f2c(20), mph(10))).toBeCloseTo(f2c(9), 0);
  });

  it('equals air temperature in calm air or above 10 °C', () => {
    expect(windChillC(-5, 2)).toBe(-5);
    expect(windChillC(12, 40)).toBe(12);
  });
});

describe('Alaska setting (about 62° N)', () => {
  const env = () => new Environment(12345, new Sky(), new EventBus(), 16);

  it('has about five and a half hours of December daylight', () => {
    expect((SUNSET - SUNRISE) / 60).toBeGreaterThan(5);
    expect((SUNSET - SUNRISE) / 60).toBeLessThan(6);
  });

  it('keeps the sun low all day and dark by late afternoon', () => {
    const e = env();
    e.setPreset('clear', true);
    e.time = (SUNRISE + SUNSET) / 2;
    const elevDeg = (Math.asin(e.sunDirection().y) * 180) / Math.PI;
    expect(elevDeg).toBeGreaterThan(2);
    expect(elevDeg).toBeLessThan(7);
    expect(e.lightLevel()).toBe('day');
    e.time = SUNSET + 90;
    expect(e.lightLevel()).toBe('dark');
    e.time = 24 * 60 + SUNRISE - 90;
    expect(e.lightLevel()).toBe('dark');
  });

  it('starts on a clear, deeply cold afternoon and clouds over as the storm nears', () => {
    const e = env();
    expect(e.preset).toBe('clear');
    expect(e.airTemperature()).toBeLessThan(-15);
    expect(e.airTemperature()).toBeGreaterThan(-30);
    expect(e.schedule[0].preset).toBe('overcast');
    expect(e.schedule.some((s) => s.preset === 'blizzard')).toBe(true);
  });
});

describe('Clothing insulation', () => {
  it('adds worn items to the base and drops with wetness', () => {
    const inv = new Inventory(new EventBus());
    inv.reset();
    const before = inv.insulation();
    expect(before).toBeCloseTo(BASE_INSULATION, 5);
    inv.add('parka', 1);
    inv.add('hat', 1);
    expect(inv.insulation()).toBeGreaterThan(before + 0.3);
    expect(Survival.effectiveInsulation(0.8, 100, false)).toBeLessThan(0.3);
  });
});
