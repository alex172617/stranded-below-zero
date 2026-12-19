/** Backpack contents and item state (flashlight charge, water quality). */
import type { EventBus } from '../core/EventBus';
import { BASE_INSULATION, CARRY_CAPACITY, ITEMS, MAX_CARRY, stackSize } from './Items';

/** What is on your hands. Gloves and mittens are worn one at a time. */
export type Handwear = 'bare' | 'gloves' | 'mittens';
const HANDWEAR = ['gloves', 'mittens'];

/** Pack slots. Identical items share a slot up to the item's stack size; clothing being worn takes none. */
export const PACK_SLOTS = 9;

/** Why something does not fit: no free slot, or too heavy to carry. */
export type NoRoom = 'slots' | 'weight';

export class Inventory {
  readonly items = new Map<string, number>();
  flashlightOn = false;
  flashlightCharge = 100; // %
  /** Liters in the bottle and whether that water is treated. */
  water = { liters: 0.5, treated: true };
  blanketActive = 0; // seconds remaining
  handwarmerActive = 0; // seconds remaining
  /** Base pack weight (clothing, shell, personal kit). */
  baseWeight = 5.5;
  /** Gloves or mittens currently on (the other pair, if carried, stays in the pack). */
  handsOn: 'gloves' | 'mittens' | null = null;

  constructor(private bus: EventBus) {}

  reset() {
    this.items.clear();
    this.flashlightOn = false;
    this.flashlightCharge = 85;
    this.water = { liters: 0.5, treated: true };
    this.blanketActive = 0;
    this.handwarmerActive = 0;
    this.handsOn = null;
  }

  has(id: string) {
    return (this.items.get(id) ?? 0) > 0;
  }

  count(id: string) {
    return this.items.get(id) ?? 0;
  }

  /** Slots an item's carried count takes (worn clothing takes none). */
  private slotsFor(id: string, n: number): number {
    if (n <= 0) return 0;
    if (this.wearing(id)) return HANDWEAR.includes(id) ? Math.ceil((n - 1) / stackSize(id)) : 0;
    return Math.ceil(n / stackSize(id));
  }

  /** The pack's slots in order, one entry per slot (a big stack fills several), with how many each holds. */
  slots(): { id: string; n: number }[] {
    const out: { id: string; n: number }[] = [];
    for (const id of this.ids()) {
      let left = this.wearing(id) ? (HANDWEAR.includes(id) ? this.count(id) - 1 : 0) : this.count(id);
      const size = stackSize(id);
      while (left > 0) {
        out.push({ id, n: Math.min(size, left) });
        left -= size;
      }
    }
    return out;
  }

  /** Items that take a pack slot, one entry per slot, in the order they were picked up. */
  slotIds(): string[] {
    return this.slots().map((s) => s.id);
  }

  slotsUsed(): number {
    return this.slots().length;
  }

  /** Why `n` more of `id` would not fit, or null if they do. */
  noRoom(id: string, n = 1): NoRoom | null {
    const def = ITEMS[id];
    const add = (def?.weight ?? 0) * n + (id === 'water' && !this.has('water') ? 1 : 0);
    if (this.weight() + add > MAX_CARRY + 1e-6) return 'weight';
    // Clothing goes on at once and takes no slot (a second pair of gloves or mittens does).
    let extra: number;
    if (HANDWEAR.includes(id)) extra = !this.handsOn ? Math.ceil((n - 1) / stackSize(id)) : this.slotsFor(id, this.count(id) + n) - this.slotsFor(id, this.count(id));
    else if (def?.worn) extra = 0;
    else extra = this.slotsFor(id, this.count(id) + n) - this.slotsFor(id, this.count(id));
    return this.slotsUsed() + extra > PACK_SLOTS ? 'slots' : null;
  }

  /** Whether `n` of `id` fit (a free slot or room in a stack, and not over the weight you can carry). */
  hasRoomFor(id: string, n = 1): boolean {
    return this.noRoom(id, n) === null;
  }

  /** How many of `n` fit. */
  roomFor(id: string, n: number): number {
    let k = n;
    while (k > 0 && !this.hasRoomFor(id, k)) k--;
    return k;
  }

  /**
   * Adds items if they all fit. Returns false (and adds nothing) when they do
   * not; the caller decides what happens to them (left where they are, or set
   * down at your feet).
   */
  add(id: string, n = 1, source = 'world'): boolean {
    const why = this.noRoom(id, n);
    if (why) {
      this.bus.emit('inventory:full', { itemId: id });
      return false;
    }
    this.items.set(id, this.count(id) + n);
    // A newly found pair goes straight on; the pair it replaces takes a slot (checked above).
    if (HANDWEAR.includes(id)) this.handsOn = id as 'gloves' | 'mittens';
    this.bus.emit('item:added', { itemId: id, count: n, source });
    return true;
  }

  remove(id: string, n = 1, reason: 'used' | 'discarded' | 'consumed' | 'dropped' = 'used') {
    const c = this.count(id);
    if (c <= 0) return false;
    if (c - n <= 0) this.items.delete(id);
    else this.items.set(id, c - n);
    if (id === 'flashlight') this.flashlightOn = false;
    if (id === this.handsOn && !this.has(id)) this.handsOn = null;
    this.bus.emit('item:removed', { itemId: id, count: n, reason });
    return true;
  }

  ids(): string[] {
    return [...this.items.keys()];
  }

  weight(): number {
    let w = this.baseWeight;
    for (const [id, n] of this.items) w += (ITEMS[id]?.weight ?? 0) * n;
    if (this.has('water')) w += this.water.liters;
    return w;
  }

  /** Clothing insulation 0..1 (base clothing plus worn items), before wetness. */
  insulation(): number {
    let ins = BASE_INSULATION;
    for (const id of this.items.keys()) if (this.wearing(id)) ins += ITEMS[id].insulation ?? 0;
    return Math.min(0.95, ins);
  }

  wearing(id: string) {
    if (HANDWEAR.includes(id)) return this.handsOn === id && this.has(id);
    return this.has(id) && !!ITEMS[id]?.worn;
  }

  handwear(): Handwear {
    return this.handsOn && this.has(this.handsOn) ? this.handsOn : 'bare';
  }

  /** Swap gloves for mittens or back. */
  wearHands(id: 'gloves' | 'mittens'): boolean {
    if (!this.has(id) || this.handsOn === id) return false;
    this.handsOn = id;
    return true;
  }

  /** Plain data for a checkpoint. */
  snapshot() {
    return { items: [...this.items], flashlightCharge: this.flashlightCharge, water: { ...this.water }, blanketActive: this.blanketActive, handwarmerActive: this.handwarmerActive, handsOn: this.handsOn };
  }

  restore(s: ReturnType<Inventory['snapshot']>) {
    this.items.clear();
    for (const [id, n] of s.items) if (ITEMS[id] && n > 0) this.items.set(id, n);
    this.flashlightOn = false;
    this.flashlightCharge = s.flashlightCharge;
    this.water = { ...s.water };
    this.blanketActive = s.blanketActive;
    this.handwarmerActive = s.handwarmerActive;
    this.handsOn = s.handsOn;
  }

  overloaded(): boolean {
    return this.weight() > CARRY_CAPACITY;
  }

  /** 0 at the comfortable load, 1 at the most you can carry. */
  load(): number {
    return Math.max(0, Math.min(1, (this.weight() - CARRY_CAPACITY) / (MAX_CARRY - CARRY_CAPACITY)));
  }

  toggleFlashlight(): boolean {
    if (!this.has('flashlight')) return false;
    if (!this.flashlightOn && this.flashlightCharge <= 0) return false;
    this.flashlightOn = !this.flashlightOn;
    this.bus.emit('flashlight:toggled', { on: this.flashlightOn });
    return true;
  }

  update(dt: number) {
    if (this.flashlightOn) {
      this.flashlightCharge = Math.max(0, this.flashlightCharge - dt * 0.3);
      if (this.flashlightCharge <= 0) {
        this.flashlightOn = false;
        this.bus.emit('notify', { text: 'Flashlight battery depleted' });
        this.bus.emit('flashlight:toggled', { on: false });
      }
    }
    if (this.blanketActive > 0) this.blanketActive = Math.max(0, this.blanketActive - dt);
    if (this.handwarmerActive > 0) this.handwarmerActive = Math.max(0, this.handwarmerActive - dt);
  }
}
