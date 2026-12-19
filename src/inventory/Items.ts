/** Item definitions. Every item has a practical gameplay purpose. */

export interface ItemDef {
  id: string;
  name: string;
  description: string;
  weight: number; // kg
  stackable: boolean;
  /** Most of this item one pack slot holds (stackable items; default 10). */
  stack?: number;
  /** Label for the primary action in the backpack, if usable. */
  useLabel?: string;
  /** Equipment that works passively or via a hotkey. */
  hotkey?: string;
  /** Clothing: worn as soon as it is picked up. */
  worn?: boolean;
  /** Insulation added while worn (0..1 scale, see Survival). */
  insulation?: number;
}

export const ITEMS: Record<string, ItemDef> = {
  flashlight: { id: 'flashlight', name: 'Flashlight', description: 'Waterproof LED flashlight. Drains its battery while on.', weight: 0.3, stackable: false, hotkey: 'F', useLabel: 'Toggle' },
  battery: { id: 'battery', name: 'Spare Batteries', description: 'Swap into the flashlight to restore full charge.', weight: 0.1, stackable: true, stack: 4, useLabel: 'Replace' },
  compass: { id: 'compass', name: 'Baseplate Compass', description: 'Shows your heading. Press G to raise it.', weight: 0.05, stackable: false, hotkey: 'G' },
  map: { id: 'map', name: 'Topographic Map', description: 'Station map with trails and landmarks. Open it with M to see where you are and where your objective is.', weight: 0.05, stackable: false, hotkey: 'M' },
  water: { id: 'water', name: 'Water Bottle', description: 'One-liter insulated bottle. Refill at the river, or melt snow on a stove.', weight: 1.0, stackable: false, useLabel: 'Drink' },
  food: { id: 'food', name: 'Ration Bars', description: 'Calorie-dense bars. Restores energy.', weight: 0.15, stackable: true, stack: 6, useLabel: 'Eat' },
  firstaid: { id: 'firstaid', name: 'First-Aid Kit', description: 'Dressings and supplies. Treats injuries.', weight: 0.6, stackable: false, useLabel: 'Treat injuries' },
  blanket: { id: 'blanket', name: 'Emergency Blanket', description: 'Reflective blanket. Wrap up to cut heat loss for a while.', weight: 0.1, stackable: false, useLabel: 'Wrap up' },
  tablets: { id: 'tablets', name: 'Purification Tablets', description: 'Treats one bottle of river water per tablet.', weight: 0.05, stackable: true, stack: 10 },
  rope: { id: 'rope', name: 'Rope (15 m)', description: 'Static rope. Can rig a handline at an anchor point.', weight: 1.4, stackable: false },
  fuse: { id: 'fuse', name: '30A Fuse', description: 'Replacement fuse for the relay tower power circuit.', weight: 0.05, stackable: false },
  flare: { id: 'flare', name: 'Signal Flare', description: 'Hand-held red flare. Bright, visible from the air for about a minute.', weight: 0.3, stackable: true, stack: 3, useLabel: 'Ignite' },
  // Winter clothing: worn as soon as it is picked up.
  parka: { id: 'parka', name: 'Insulated Parka', description: 'Down parka with a water-resistant shell. Worn. Adds the most insulation of any layer.', weight: 1.2, stackable: false, worn: true, insulation: 0.26 },
  hat: { id: 'hat', name: 'Wool Hat', description: 'Covers head and ears. Worn. Cuts heat loss and protects ears from frostbite.', weight: 0.1, stackable: false, worn: true, insulation: 0.08 },
  gloves: { id: 'gloves', name: 'Insulated Gloves', description: 'Charcoal softshell gloves with a reinforced palm. Fingers free for fine work.', weight: 0.15, stackable: false, worn: true, insulation: 0.05 },
  mittens: { id: 'mittens', name: 'Insulated Mittens', description: 'Fingers share one shell, so mittens are warmer than gloves, but clumsier for fine work like matches or small parts.', weight: 0.2, stackable: false, worn: true, insulation: 0.07 },
  'dry-layers': { id: 'dry-layers', name: 'Dry Base Layers', description: 'A spare set of dry wool base layers in a waterproof bag.', weight: 0.5, stackable: false, useLabel: 'Change into dry layers' },
  handwarmer: { id: 'handwarmer', name: 'Hand Warmers', description: 'Air-activated heat packs. Each pair warms hands for a while.', weight: 0.05, stackable: true, stack: 6, useLabel: 'Activate a pair' },
  firewood: { id: 'firewood', name: 'Firewood', description: 'An armload of dry wood. Feeds the cabin stove for about four hours, or an open campfire for about an hour and a half.', weight: 3.0, stackable: true, stack: 2 },
  // Bushcraft: fire in the open, and snares.
  axe: { id: 'axe', name: 'Hatchet', description: 'Short camp axe. Fell standing dead spruce for firewood, or cut green poles for a fire base on snow.', weight: 0.9, stackable: false },
  firekit: { id: 'firekit', name: 'Matches and Tinder', description: 'Waterproof matches and dry cotton tinder in a sealed tin. Enough for a few fires.', weight: 0.1, stackable: true, stack: 3, useLabel: 'Build a fire here' },
  kindling: { id: 'kindling', name: 'Kindling', description: 'A bundle of thin dead twigs. Catches from the tinder and lights the bigger wood.', weight: 0.3, stackable: true, stack: 3 },
  greenpoles: { id: 'greenpoles', name: 'Green Poles', description: 'Wrist-thick poles cut from a live spruce. Laid side by side on the snow, they make a dry base for a fire.', weight: 2.0, stackable: true, stack: 1 },
  snare: { id: 'snare', name: 'Snare Wire', description: 'Brass wire for small-game snares. Set one on a hare run, then come back later to check it.', weight: 0.05, stackable: true, stack: 6 },
  // Station power and the old snowmachine.
  fuel: { id: 'fuel', name: 'Fuel Can', description: 'A 10-litre can of gasoline, heavy and awkward. Enough to refill the station generator, or the old snowmachine.', weight: 9, stackable: true, stack: 1 },
  sparkplug: { id: 'sparkplug', name: 'Spark Plug', description: 'A new spark plug, still in its box. Small-engine part.', weight: 0.05, stackable: true, stack: 2 },
  hare: { id: 'hare', name: 'Snowshoe Hare', description: 'A snared hare. Cook it thoroughly over a fire or on the stove before eating.', weight: 1.5, stackable: true, stack: 2 },
  'cooked-hare': { id: 'cooked-hare', name: 'Cooked Hare', description: 'Hot roast hare, cooked through. A big meal.', weight: 0.9, stackable: true, stack: 2, useLabel: 'Eat' },
  // Hunting: the station's rifle, and what it can put on the table.
  rifle: { id: 'rifle', name: 'Hunting Rifle', description: 'Bolt-action rifle with a low-power scope and a four-round magazine. Kept unloaded. Select it to carry it ready: hold right mouse to aim, left mouse to fire, R to load.', weight: 3.6, stackable: false, useLabel: 'Carry it ready' },
  ammo: { id: 'ammo', name: 'Rifle Cartridges', description: 'Loose rifle cartridges. Every round counts: there are no more at the station.', weight: 0.03, stackable: true, stack: 20 },
  meat: { id: 'meat', name: 'Raw Meat', description: 'A load of raw meat, cut from the carcass. Never eat game raw: cook it all the way through over a fire or on the stove.', weight: 2.5, stackable: true, stack: 2 },
  'cooked-meat': { id: 'cooked-meat', name: 'Cooked Meat', description: 'Meat roasted all the way through. A big meal that keeps you warm for hours.', weight: 1.5, stackable: true, stack: 2, useLabel: 'Eat' },
  campstove: { id: 'campstove', name: 'Camp Stove', description: 'Small propane stove with a pot for melting snow. It has no chimney: its exhaust contains carbon monoxide.', weight: 0.8, stackable: false, useLabel: 'Melt snow' },
};

/** Insulation of the clothing you arrive in (base layers, fleece, shell, boots). */
export const BASE_INSULATION = 0.42;

export const CARRY_CAPACITY = 14; // kg before movement slows (the full winter kit is about 12 kg; firewood is heavy)
/** The most you can carry at all (kg, including the clothes and kit you arrive with): nothing more can be picked up. */
export const MAX_CARRY = 25;

/** How many of an item one pack slot holds. */
export function stackSize(id: string): number {
  const d = ITEMS[id];
  return d?.stackable ? d.stack ?? 10 : 1;
}
