/**
 * The winter scenario, "Whiteout at Caribou Fork": five chapters from the drop
 * to extraction. Places items, registers interactions, watches the situation
 * every frame, feeds the Decision Engine and links consequences across
 * systems.
 *
 *  1. The Drop         dropped off for three days: gear up, reach the cabin, light the stove
 *  2. The Warning      an emergency broadcast: the blizzard is early, the pickup is
 *                      cancelled, then the station's power and radio go dead; the night
 *  3. Cut Off          morning: find why the station has no power, search the nearby
 *                      buildings for fuel, restart the generator, try the radio
 *  4. The Last Signal  Relay Tower 3 is down: prepare, cross the river, repair it and
 *                      transmit; receive the rescue team's instructions
 *  5. Extraction       reach the landing zone, light a flare, hold on, board
 *
 * Endings: Rescued (the helicopter that dropped you off picks you up at Ridge
 * Meadow after your distress call), Sheltered (with station power back you hear
 * Dispatch, stay put, and the same crew collects you from the landing clearing),
 * Self-Rescue (repair the station's old snowmachine and ride out the Winter
 * Trail) and Lost.
 *
 * There is always a valid route to completion: the fuse is in the cabin, both
 * river crossings are reachable, the tower panel state persists, and the
 * helicopter launches once the weather allows.
 */
import { settle } from '../world/Settle';
import * as THREE from 'three';
import type { Game } from '../core/Game';
import { HELI_CLEAR_MARGIN, HELI_CLEAR_RADIUS } from '../world/Airspace';
import { landmark, LANDMARKS, riverDX, riverHalfWidth, riverSignedDistance, trailDistance, BRIDGE_Z, FORD_Z } from '../world/Layout';
import { makeItemModel } from '../world/ItemModels';
import { ITEMS, MAX_CARRY } from '../inventory/Items';
import { PACK_SLOTS } from '../inventory/Inventory';

/** What a dropped item remembers until it is picked up again. */
interface DropState {
  charge?: number;
  water?: { liters: number; treated: boolean };
}
import { newTowerState, buildTowerPanel, type TowerState } from '../ui/TowerPanel';
import type { ObjectiveStep } from '../ui/Hud';
import { addSnow } from '../rendering/Shared';
import { Survival } from '../survival/Survival';
import { GAME_MINUTES_PER_SECOND } from '../environment/Environment';
import { Bushcraft } from './Bushcraft';
import { Wildlife } from './Wildlife';
import { Hunting, AMMO_FOUND } from './Hunting';
import { Station, SLED_MAX } from './Station';
import { windChillC } from '../environment/Environment';

export interface GoalStep {
  label: string;
  detail?: string;
  state: 'done' | 'now' | 'todo';
}
export interface GoalWay {
  name: string;
  text: string;
  steps: GoalStep[];
  note?: string;
  /** Which plan this way is, and whether it is the one chosen (null before the choice is open). */
  plan: Exclude<Plan, 'undecided'>;
  chosen: boolean;
}
export type Plan = 'undecided' | 'rescue' | 'wait' | 'sled';

export interface GoalView {
  lead: string;
  steps: GoalStep[];
  ways: GoalWay[];
  after: string;
  /** The choice of way out is open (after the station radio); the page can change the plan. */
  canChoose: boolean;
}

export const CHAPTERS = ['The Drop', 'The Warning', 'Cut Off', 'The Last Signal', 'Extraction'];

export const OBJECTIVES: Record<string, string> = {
  cabin: 'Reached the ranger cabin',
  fire: 'Lit the cabin stove',
  broadcast: 'Heard the emergency broadcast',
  night: 'Made it through the night',
  generator: 'Restored station power',
  contact: 'Heard Dispatch on the station radio',
  lzReturn: 'Made it back to the landing clearing',
  sled: 'Got the old snowmachine running',
  ride: 'Rode out on the Winter Trail',
  map: 'Found the station map',
  fuse: 'Found the replacement fuse',
  river: 'Crossed the river',
  tower: 'Reached Relay Tower 3',
  power: 'Restored tower power',
  transmit: 'Sent the distress call',
  meadow: 'Reached Ridge Meadow',
  board: 'Boarded the rescue helicopter',
};

/** Objectives that belong to each ending's route (the report counts against these). */
const BASE = ['cabin', 'fire', 'broadcast', 'night'];
export const OBJECTIVE_PATHS: Record<string, string[]> = {
  rescued: [...BASE, 'map', 'fuse', 'river', 'tower', 'power', 'transmit', 'meadow', 'board'],
  sheltered: [...BASE, 'generator', 'contact', 'lzReturn', 'board'],
  'self-rescue': [...BASE, 'sled', 'ride'],
};

/**
 * Earliest the welfare flight reaches the landing clearing: day four, 11:00. The front
 * stalls over the pass, so staying put means two more nights (after the first) on your
 * own: firewood, food and water for each of them.
 */
const WELFARE_FLIGHT = 3 * 24 * 60 + 11 * 60;
/** Within this many minutes of the welfare flight, the cabin offers to wait for it. */
const WELFARE_WAIT = 6 * 60;

type HeliPhase = 'none' | 'grounded' | 'inbound' | 'circling' | 'landing' | 'landed' | 'departing';

/** Game hours one armload of firewood burns. */
const LOAD_HOURS = 4;
/** First light the morning after (minutes since the first midnight). */
const WAKE_TIME = 24 * 60 + 9 * 60 + 10;

/** HH:MM for a game time in minutes. */
function hhmm(t: number): string {
  const m = ((Math.round(t) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

export class Mission {
  chapter = 0;
  readonly completed = new Set<string>();
  readonly discovered = new Set<string>();
  private inside = new Set<string>();
  readonly flags = {
    crateChecked: false,
    mittenWorkTold: false,
    radioTried: false,
    notesRead: false,
    bridgeInspected: false,
    bridgeRigged: false,
    bridgeCollapsed: false,
    bridgeCrossed: false,
    routeChosen: false,
    weatherDecided: false,
    stormArrived: false,
    stormPending: false,
    nightDecided: false,
    slept: false,
    darkRecorded: false,
    deepRecorded: false,
    leftLz: false,
    firstWaterRecorded: false,
    untreatedDrinkRecorded: false,
    cabinVisited: false,
    coRecorded: false,
    meltRecorded: false,
    ateSnowRecorded: false,
    exertRecorded: false,
    co35: false,
    co65: false,
    broadcastStarted: false,
    contactTried: false,
    dlpTold: false,
  };
  /** Where the helicopter picks you up: Ridge Meadow (after a distress call) or the landing clearing (welfare flight). */
  heliZone: 'meadow' | 'lz' = 'meadow';
  /** Game time the welfare flight arrives, once Dispatch has said so. */
  flightAt: number | null = null;
  tower: TowerState = newTowerState();
  private itemGroup = new THREE.Group();
  private offTimer = 0;
  private lastTrailDistance = 0;
  private offRecords = 0;
  private offEpisodeRecorded = false;
  private coldTimer = -1;
  private coldRecords = 0;
  private wetTimer = -1;
  private wetRecords = 0;
  private frostTimer = -1;
  private frostRecords = 0;
  private flashTimes: number[] = [];
  private lastCollapseAt = -100;

  /* ---- Cabin stove and firewood */
  stoveLit = false;
  /** Game hours of fuel left in the stove. */
  stoveFuel = 0;
  /** Armloads in the wood box beside the stove. */
  woodbox = 1;
  /** Armloads left on the woodpile outside. */
  woodpile = 4;
  private objTimer = 0;
  /** How warm the cabin is, 0..1 (rises after lighting the stove). */
  cabinHeat = 0;
  private fireLight: THREE.PointLight | null = null;
  private woodpileGroup = new THREE.Group();
  /** Real seconds the camp stove keeps burning, and where. */
  private campStoveT = 0;
  private campStoveWhere = '';
  /** Melted snow in the bottle is still warm (liters). */
  warmWater = 0;

  heli: HeliPhase = 'none';
  get heliPhase() {
    return this.heli;
  }
  /** Automated tests only: skip the remaining inbound flight time. */
  debugSkipHeli() {
    if (this.heli === 'inbound') this.heliT = this.heliETA - 2;
  }
  private heliT = 0;
  private heliETA = 0;
  /** First light of the next morning (game minutes): the first night, then the second. */
  private nextWake = WAKE_TIME;
  /** Dispatch has the call but the weather holds the aircraft until the next morning. */
  private heldOver = false;
  /** When the held-over flight takes off (game minutes), set on waking from the second night. */
  private launchAt: number | null = null;
  /** Safe altitudes along the inbound track (101 samples), and the orbit altitude over the meadow. */
  private inboundSafe: number[] | null = null;
  private orbitY: number | null = null;
  /** Orbit height over the pickup zone: 45 m above it, or higher if trees or the tower on the circle need it. */
  private orbitAltitude(): number {
    if (this.orbitY === null) {
      const m = landmark(this.heliZone);
      const gy = this.g.world.hf.height(m.x, m.z);
      this.orbitY = Math.max(gy + 45, this.g.world.airspace.ringCeiling(m.x, m.z, 40, HELI_CLEAR_RADIUS) + HELI_CLEAR_MARGIN);
    }
    return this.orbitY;
  }
  private signalWait = 0;
  private signalled = false;
  private ending = false;
  private crossedSide: 'west' | 'east' = 'west';
  /** The way out the player has chosen (they can change it from the pause menu). */
  plan: Plan = 'undecided';
  private messageTimers: number[] = [];

  /** Axe, campfire and snares. */
  bush!: Bushcraft;
  /** Moose, caribou and snowshoe hares. */
  wild!: Wildlife;
  /** Station generator and the old snowmachine. */
  station!: Station;
  /** The station rifle, and carcasses. */
  hunt!: Hunting;

  /** Raw food in the pack that can be cooked, and what it becomes. */
  rawFood(): { raw: string; cooked: string; name: string } | null {
    const inv = this.g.inventory;
    if (inv.has('meat')) return { raw: 'meat', cooked: 'cooked-meat', name: 'meat' };
    if (inv.has('hare')) return { raw: 'hare', cooked: 'cooked-hare', name: 'hare' };
    return null;
  }

  /** Dispatch has been heard on the station radio. */
  get contactMade() {
    return this.flags.contactTried;
  }

  constructor(private g: Game) {}

  /** Game time passed outside the frame loop (timed actions): the stove keeps burning. */
  passTime(hours: number) {
    this.burnFuel(hours);
    this.bush?.burnFires(hours);
    this.hunt?.passTime(hours);
  }

  /** Records melting snow for water (first time only). */
  recordMelt(method: string) {
    if (this.flags.meltRecorded) return;
    this.flags.meltRecorded = true;
    this.g.decisions.record('water-from-snow', 'melted', { method });
  }

  /** Strength of an unvented combustion source in the building `where`. */
  coSource(where: string): number {
    return this.campStoveT > 0 && where !== '' && where === this.campStoveWhere ? 1 : 0;
  }

  /* ------------------------------------------------------------------ Setup */
  async setup() {
    const g = this.g;
    this.itemGroup.name = 'items';
    g.scene.add(this.itemGroup);
    const S = g.world.structures;
    const placed: { model: THREE.Object3D; at: THREE.Vector3; ground: boolean }[] = [];
    const place = async (item: string, anchor: string, opts: { count?: number; offset?: [number, number, number]; rotY?: number; ground?: boolean; alignToAnchor?: boolean; fixed?: boolean } = {}) => {
      const a = S.anchors.get(anchor);
      if (!a) return;
      const pos = a.getWorldPosition(new THREE.Vector3());
      if (opts.offset) pos.add(new THREE.Vector3(...opts.offset));
      if (opts.ground) pos.y = g.world.hf.height(pos.x, pos.z) + 0.02;
      const model = await makeItemModel(item, g.assets);
      model.position.copy(pos);
      model.rotation.y = opts.rotY ?? Math.random() * Math.PI;
      // Turned with the building it sits in (for a rack built to fit it).
      if (opts.alignToAnchor) model.rotation.y += new THREE.Euler().setFromQuaternion(a.getWorldQuaternion(new THREE.Quaternion()), 'YXZ').y;
      this.itemGroup.add(model);
      const id = `${item}@${anchor}`;
      this.placedModels.set(id, model);
      const at = pos.clone().add(new THREE.Vector3(0, 0.05, 0));
      if (!opts.fixed) placed.push({ model, at, ground: !!opts.ground });
      g.interactions.add({
        id,
        position: at,
        radius: 0.28,
        object: model,
        enabled: () => true,
        prompt: () => (this.cantTake(item, opts.count ?? 1) ?? (ITEMS[item].worn ? `Put on ${ITEMS[item].name}` : `Pick up ${ITEMS[item].name}${(opts.count ?? 1) > 1 ? ` ×${opts.count}` : ''}`)),
        action: () => {
          if (!g.inventory.add(item, opts.count ?? 1, anchor)) {
            g.hud.notify(this.packFullText(item, opts.count ?? 1), 'alert', 5000);
            return;
          }
          g.audio.pickup();
          g.hud.notify(ITEMS[item].worn ? `Wearing: ${ITEMS[item].name}` : `${ITEMS[item].name}${(opts.count ?? 1) > 1 ? ` ×${opts.count}` : ''} added to backpack`);
          g.interactions.remove(id);
          model.removeFromParent();
          this.taken.add(id);
          this.onPickup(item);
        },
      });
    };
    await Promise.all([
      place('parka', 'lz-crate', { rotY: 0.3 }),
      place('hat', 'lz-crate-a', { offset: [0, 0.1, 0] }),
      place('gloves', 'lz-crate-c', { offset: [0, 0.1, 0] }),
      place('flashlight', 'lz-crate-b', { offset: [0, 0.1, 0] }),
      place('compass', 'lz-crate-d', { offset: [0, 0.1, 0] }),
      place('map', 'cabin-map', { rotY: 0.2 }),
      place('fuse', 'cabin-fuse'),
      place('tablets', 'cabin-tablets', { count: 3 }),
      place('campstove', 'cabin-tablets', { offset: [-0.45, 0, 0], rotY: 0 }),
      place('food', 'cabin-food', { count: 1 }),
      place('dry-layers', 'cabin-food', { offset: [-0.5, 0, 0] }),
      place('mittens', 'cabin-food', { offset: [0.45, 0, 0] }),
      place('blanket', 'cabin-blanket'),
      place('rope', 'shed-rope'),
      place('battery', 'shed-battery'),
      place('flare', 'shed-flare'),
      place('handwarmer', 'shed-battery', { count: 2, offset: [0.35, 0, 0.05] }),
      place('firstaid', 'camp-crate'),
      place('axe', 'lz-crate', { offset: [0.05, 0.02, 0.28], rotY: 0.4 }),
      place('firekit', 'lz-crate-d', { count: 3, offset: [-0.12, 0.1, 0.12] }),
      place('snare', 'shed-flare', { count: 3, offset: [-0.4, 0, 0.05] }),
      // Scarce on purpose: one ration in the cabin, the last two cans of fuel at the
      // old camp (the station generator, the relay hut generator and the snowmachine
      // all want one), and a box of two plugs in the shed.
      place('fuel', 'camp-crate', { offset: [0.75, 0, 0.3], ground: true, rotY: 1.1 }),
      place('fuel', 'camp-table', { offset: [0.9, 0, -0.5], ground: true, rotY: 2.3 }),
      place('sparkplug', 'shed-battery', { offset: [-0.35, 0, 0.05], count: 2 }),
      // The station rifle on its wall rack (unloaded), and one part-box of cartridges on the shelf.
      place('rifle', 'cabin-rifle', { rotY: Math.PI / 2, alignToAnchor: true, fixed: true }),
      place('ammo', 'cabin-fuse', { count: AMMO_FOUND, offset: [-0.4, 0, 0.02], rotY: 0.3 }),
    ]);
    // Set every item down on whatever is under it (crate, shelf, table, another
    // item or the snow), lowest first so stacked items land on the ones below.
    const ground = (x: number, z: number) => g.world.groundHeight(x, z);
    const bottom = (o: THREE.Object3D) => new THREE.Box3().setFromObject(o).min.y;
    placed.sort((a, b) => bottom(a.model) - bottom(b.model));
    for (const it of placed) it.at.y += settle(it.model, ground, it.ground ? 'sink' : 'rest', [S.group, this.itemGroup]);
    this.buildCabinFire();
    this.registerFixed();
    this.bush = new Bushcraft(g, this);
    await this.bush.setup();
    this.hunt = new Hunting(g, this);
    this.wild = new Wildlife(g, this);
    await this.wild.setup(this.bush);
    this.station = new Station(g, this);
    await this.station.setup();
  }

  private anchorPos(name: string): THREE.Vector3 {
    const a = this.g.world.structures.anchors.get(name);
    return a ? a.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3();
  }

  /** Stove glow and the snowy woodpile beside the cabin door. */
  private buildCabinFire() {
    const g = this.g;
    const stove = g.world.structures.stovePosition;
    this.fireLight = g.borrowPointLight(0xff8a3c, 9, 2);
    this.fireLight.position.copy(stove).add(new THREE.Vector3(0, 0.15, 0));
    // Woodpile against the wall, a few meters along from the door.
    const c = landmark('cabin');
    const door = this.anchorPos('cabin-door');
    const out = new THREE.Vector3(door.x - c.x, 0, door.z - c.z).normalize();
    const side = new THREE.Vector3(-out.z, 0, out.x);
    const pos = door.clone().addScaledVector(side, 2.6).addScaledVector(out, -0.7);
    pos.y = g.world.hf.height(pos.x, pos.z);
    const bark = addSnow(new THREE.MeshStandardMaterial({ color: 0x5b4733, roughness: 0.95 }), { amount: 0.9, from: 0.3, to: 0.7 });
    const cut = addSnow(new THREE.MeshStandardMaterial({ color: 0xa88458, roughness: 0.9 }), { amount: 0.9, from: 0.3, to: 0.7 });
    const geo = new THREE.CylinderGeometry(0.09, 0.1, 0.55, 7);
    for (let layer = 0; layer < 4; layer++) {
      const row = new THREE.Group();
      for (let i = 0; i < 6; i++) {
        const m = new THREE.Mesh(geo, [bark, cut, cut]);
        m.rotation.x = Math.PI / 2;
        m.position.set((i - 2.5) * 0.2 + (layer % 2) * 0.1, 0.1 + layer * 0.18, 0);
        m.castShadow = true;
        row.add(m);
      }
      this.woodpileGroup.add(row);
    }
    this.woodpileGroup.position.copy(pos);
    this.woodpileGroup.rotation.y = Math.atan2(side.x, side.z) + Math.PI / 2;
    this.itemGroup.add(this.woodpileGroup);
    // Bottom logs on the lowest ground under the pile: none hanging over a slope.
    pos.y += settle(this.woodpileGroup, (x, z) => g.world.groundHeight(x, z), 'sink');
    g.interactions.add({
      id: 'woodpile', position: pos.clone().add(new THREE.Vector3(0, 0.5, 0)), radius: 0.7, reach: 3,
      enabled: () => this.woodpile > 0,
      prompt: () => this.cantTake('firewood') ?? `Take an armload of firewood (${this.woodpile} left)`,
      action: () => {
        if (!g.inventory.add('firewood', 1, 'woodpile')) {
          g.hud.notify(this.packFullText('firewood'), 'alert', 5000);
          return;
        }
        this.woodpile--;
        g.audio.pickup();
        g.hud.notify(`Firewood added (${g.inventory.count('firewood')} armload${g.inventory.count('firewood') > 1 ? 's' : ''}) · about ${LOAD_HOURS} h of heat each`);
        this.woodpileGroup.children[this.woodpile]?.removeFromParent();
        this.refreshObjective();
      },
    });
  }

  private registerFixed() {
    const g = this.g;
    const I = g.interactions;
    I.add({
      id: 'cabin-radio', position: this.anchorPos('cabin-radio').add(new THREE.Vector3(0, 0.15, 0)), radius: 0.35, enabled: () => true,
      prompt: () => (this.flags.radioTried ? 'Try the radio again' : 'Use the station radio'),
      action: () => this.useCabinRadio(),
    });
    I.add({
      id: 'cabin-notes', position: this.anchorPos('cabin-notes'), radius: 0.35, enabled: () => true,
      prompt: () => 'Read station notes',
      action: () => {
        this.flags.notesRead = true;
        g.modals.dialog('Station Notes', [
          'Relay Tower 3: east ridge, northeast of the footbridge. Emergency relay is on CHANNEL 4.',
          'Spare 30A fuse in the shelf box. Footbridge mid-span is rotten. Rope for a handline is in the equipment shed. The ford downstream means wading in winter.',
          'Firewood is stacked outside by the door. One armload keeps the stove going about four hours. The hatchet in the drop crate is for the dead spruce: plenty of standing dead along the trails.',
          'Snare wire is in the shed. Hare runs all through the black spruce this year. Moose in the river willows most mornings: give them room. Bears are denned up till spring.',
          'Generator behind the cabin runs the light and the radio. Keep its tank topped up; spare fuel in the shed. The old snowmachine quit on me at the survey camp: needs a plug and gas.',
        ], [['Signed', 'J. Okafor, station tech']], [{ label: 'Close', primary: true, action: () => g.resumeFromModal() }]);
        g.pauseForModal();
      },
    });
    I.add({
      id: 'cabin-stove', position: this.anchorPos('cabin-stove'), radius: 0.5, enabled: () => true,
      prompt: () => this.stovePrompt(),
      action: () => this.useStove(),
    });
    I.add({
      id: 'stove-pot', position: this.anchorPos('cabin-stove').add(new THREE.Vector3(0, 0.35, 0)), radius: 0.3,
      enabled: () => this.stoveLit && g.inventory.has('water') && g.inventory.water.liters < 0.95,
      prompt: () => 'Melt snow in the stove pot (about 20 min)',
      action: () => this.meltOnWoodStove(),
    });
    I.add({
      id: 'stove-cook', position: this.anchorPos('cabin-stove').add(new THREE.Vector3(0.25, 0.35, 0)), radius: 0.3,
      enabled: () => this.stoveLit && !!this.rawFood(),
      prompt: () => `Cook the ${this.rawFood()?.name ?? 'meat'} on the stove (about 40 min)`,
      action: () => {
        const f = this.rawFood();
        if (!f) return;
        g.pauseForModal();
        g.screens.setFade(1, 0.5);
        window.setTimeout(() => {
          g.env.skip(40);
          this.passTime(40 / 60);
          g.inventory.remove(f.raw, 1, 'used');
          this.give(f.cooked, 1, 'cooked');
          g.screens.setFade(0, 0.8);
          g.resumeFromModal();
          g.hud.notify(`Cooked the ${f.name} all the way through on the stove`);
        }, 550);
      },
    });
    I.add({
      id: 'cabin-bed', position: this.anchorPos('cabin-bunk'), radius: 0.6,
      enabled: () => true,
      prompt: () => (!this.restIsOvernight() ? 'Rest a while' : this.g.env.lightLevel() === 'day' ? 'Wait out the storm here' : 'Bed down for the night'),
      action: () => this.restDialog('cabin'),
    });
    I.add({
      id: 'hut-wait', position: this.anchorPos('tower-panel').add(new THREE.Vector3(0, -0.6, 0)), radius: 0.7, reach: 2.5,
      enabled: () => this.restIsOvernight() || this.heldOver,
      prompt: () => (this.restIsOvernight() ? 'Wait out the night in the hut (no stove)' : 'Rest in the hut until dark (no stove)'),
      action: () => this.restDialog('hut'),
    });
    I.add({
      id: 'camp-notes', position: this.anchorPos('camp-notes'), radius: 0.35, enabled: () => true,
      prompt: () => 'Read field notebook',
      action: () => {
        g.modals.dialog('Field Notebook (frozen stiff)', [
          'Nov 30. Snow early this year. Footbridge planks soft mid-span; roped across with a handline from the anchor post on the west end.',
          'Dec 2. Waded the ford. Boots froze solid on the walk back. Not again without dry socks.',
          'Dec 4. Snowmachine died here: out of gas, plug fouled. Left it with a full can for next trip. The Winter Trail west of camp runs all the way out to the highway.',
        ], [], [{ label: 'Close', primary: true, action: () => g.resumeFromModal() }]);
        g.pauseForModal();
        this.discover('camp');
      },
    });
    I.add({
      id: 'bridge-sign', position: this.anchorPos('bridge-sign'), radius: 0.6, enabled: () => true,
      prompt: () => 'Inspect warning sign',
      action: () => {
        this.flags.bridgeInspected = true;
        this.thought(g.inventory.has('rope') ? 'Mid-span planks are rotten under the snow. The west anchor post could take a rope handline.' : 'Mid-span planks are rotten under the snow. Not safe without a handline.', 5500);
      },
    });
    I.add({
      id: 'bridge-anchor', position: this.anchorPos('bridge-anchor'), radius: 0.5, enabled: () => !this.flags.bridgeRigged && !this.flags.bridgeCollapsed,
      prompt: () => (g.inventory.has('rope') ? 'Rig a rope handline' : 'Anchor post (needs rope)'),
      action: () => {
        if (!g.inventory.has('rope')) {
          this.thought('A solid anchor post. With rope I could rig a handline across.', 4000);
          return;
        }
        g.inventory.remove('rope', 1, 'used');
        this.flags.bridgeRigged = true;
        this.flags.bridgeInspected = true;
        g.world.structures.bridgeRope!.visible = true;
        g.audio.pickup();
        g.hud.notify('Handline rigged across the footbridge');
      },
    });
    I.add({
      id: 'tower-panel', position: this.anchorPos('tower-panel'), radius: 0.6, enabled: () => true,
      prompt: () => (this.tower.transmitted ? 'Relay panel (transmission sent)' : 'Use relay control panel'),
      action: () => this.openTowerPanel(),
    });
    I.add({
      id: 'heli-board', position: new THREE.Vector3(), radius: 2.2, reach: 5,
      enabled: () => this.heli === 'landed',
      prompt: () => 'Board the helicopter',
      action: () => this.board(),
    });
    I.add({
      id: 'river-refill', position: new THREE.Vector3(0, -999, 0), radius: 0.8, reach: 3,
      enabled: () => g.inventory.has('water') && g.inventory.water.liters < 1,
      prompt: () => 'Refill water bottle',
      action: () => this.refillDialog(),
    });
  }

  /* ------------------------------------------------------------ Narrative */
  start() {
    this.setChapter(0);
    this.g.inventory.add('water', 1, 'start');
    this.g.inventory.add('food', 1, 'start');
    this.discover('lz');
    this.say('Pilot', 'That clearing is you. The cabin is a short walk up the trail. Check in on the station radio.', 6000, 'radio', 2);
    this.say('Pilot', 'Winter gear is in the crate. Put it on now, not when you are cold. Pickup is right here in three days. See you then.', 6500, 'radio', 9);
    this.messageTimers.push(window.setTimeout(() => {
      if (!this.flags.leftLz) this.thought(this.flags.crateChecked ? 'Follow the trail to the cabin before the weather turns.' : 'Gear up at the crate, then follow the trail to the cabin.', 4500);
    }, 17000));
  }

  /** Queue a caption (and radio audio for radio lines). */
  say(speaker: string, text: string, ms: number, kind: 'radio' | 'thought' | 'system', delaySec = 0) {
    const fire = () => {
      if (kind === 'radio') this.g.audio.radio(Math.min(5, ms / 1000 - 0.5));
      this.g.bus.emit('caption', { speaker, text, duration: ms, kind });
    };
    if (delaySec <= 0) fire();
    else this.messageTimers.push(window.setTimeout(fire, delaySec * 1000));
  }

  /** The player opened the map or raised the compass: counts as S.T.O.P. if off-trail. */
  onNavigationCheck() {
    if (this.offTimer > 15 && !this.offEpisodeRecorded && this.offRecords < 2) {
      this.offEpisodeRecorded = true;
      this.offRecords++;
      this.g.decisions.record('off-route', 'reoriented', { distance: this.lastTrailDistance });
    }
  }

  cancelMessages() {
    this.messageTimers.forEach((t) => clearTimeout(t));
    this.messageTimers = [];
  }

  thought(text: string, ms = 4000) {
    this.say('You', text, ms, 'thought');
  }

  dispose() {
    this.messageTimers.forEach((t) => clearTimeout(t));
    this.itemGroup.removeFromParent();
    this.g.returnPointLight(this.fireLight);
    this.g.returnPointLight(this.hunt?.flash);
    this.bush?.dispose();
    this.wild?.dispose();
    this.station?.dispose();
  }

  /** Whether now is a sensible moment to save (no flight under way, not riding out, not ending). */
  canCheckpoint(): boolean {
    return this.saveBlocker() === null;
  }

  /** Why the game cannot be saved right now, or null when it can. */
  saveBlocker(): string | null {
    if (this.ending) return 'The expedition is ending.';
    if (this.heli !== 'none' && this.heli !== 'grounded') return 'The helicopter is in the air.';
    if (this.station?.riding) return 'You are riding the snowmachine.';
    if (this.bush?.felling) return 'You are felling a tree.';
    if (this.campStoveT > 0) return 'The camp stove is burning.';
    return null;
  }

  /** Plain data for a checkpoint. */
  snapshot() {
    return {
      chapter: this.chapter,
      completed: [...this.completed],
      discovered: [...this.discovered],
      flags: { ...this.flags },
      heliZone: this.heliZone,
      flightAt: this.flightAt,
      tower: { ...this.tower },
      stoveLit: this.stoveLit,
      stoveFuel: this.stoveFuel,
      woodbox: this.woodbox,
      woodpile: this.woodpile,
      cabinHeat: this.cabinHeat,
      warmWater: this.warmWater,
      heli: this.heli,
      heliETA: this.heliETA,
      nextWake: this.nextWake,
      heldOver: this.heldOver,
      launchAt: this.launchAt,
      crossedSide: this.crossedSide,
      plan: this.plan,
      records: { off: this.offRecords, cold: this.coldRecords, wet: this.wetRecords, frost: this.frostRecords },
      taken: [...this.taken],
      dropped: [...this.droppedItems.values()].filter((d) => d.n > 0),
      felled: this.bush.felledTrees(),
      camp: this.bush.snapshotCamp(),
      bushFlags: { ...this.bush.flags },
      mag: this.hunt.mag,
      station: this.station.snapshot(),
    };
  }

  /** Puts a checkpoint back on a freshly set-up mission (instead of start()). */
  restore(s: ReturnType<Mission['snapshot']>) {
    const g = this.g;
    this.chapter = s.chapter;
    for (const id of s.completed) this.completed.add(id);
    for (const id of s.discovered) this.discovered.add(id);
    Object.assign(this.flags, s.flags);
    this.heliZone = s.heliZone;
    this.flightAt = s.flightAt;
    Object.assign(this.tower, s.tower);
    this.stoveLit = s.stoveLit;
    this.stoveFuel = s.stoveFuel;
    this.woodbox = s.woodbox;
    this.woodpile = s.woodpile;
    while (this.woodpileGroup.children.length > this.woodpile) this.woodpileGroup.children[this.woodpileGroup.children.length - 1].removeFromParent();
    this.cabinHeat = s.cabinHeat;
    this.warmWater = s.warmWater;
    this.heli = s.heli === 'grounded' ? 'grounded' : 'none';
    this.heliETA = s.heliETA;
    this.nextWake = s.nextWake;
    this.heldOver = s.heldOver;
    this.launchAt = s.launchAt;
    this.crossedSide = s.crossedSide;
    this.plan = s.plan ?? 'undecided';
    this.offRecords = s.records.off;
    this.coldRecords = s.records.cold;
    this.wetRecords = s.records.wet;
    this.frostRecords = s.records.frost;
    for (const id of s.taken) {
      this.taken.add(id);
      g.interactions.remove(id);
      this.placedModels.get(id)?.removeFromParent();
    }
    for (const d of s.dropped) this.spawnDropped(d.id, d.n, d.state, d.pos);
    this.bush.restoreFelled(s.felled);
    this.bush.restoreCamp(s.camp);
    Object.assign(this.bush.flags, s.bushFlags);
    this.hunt.mag = s.mag;
    this.station.restore(s.station);
    const S = g.world.structures;
    if (this.flags.bridgeRigged && S.bridgeRope) S.bridgeRope.visible = true;
    if (this.flags.bridgeCollapsed) S.collapseBridge();
    if (this.tower.breaker && S.towerLight) S.towerLight.intensity = 30;
    // Story beats that were mid-way when the save was made are finished now.
    this.flushStory();
    g.audio.setMusicMood(this.chapter === 1 || this.chapter === 2 ? 'tense' : this.chapter >= 3 ? 'resolve' : 'calm');
    this.refreshObjective();
  }

  setChapter(i: number) {
    this.chapter = i;
    // A checkpoint when each chapter after the first begins (saved once the moment is calm).
    if (i >= 1) this.g.requestCheckpoint(CHAPTERS[i]);
    this.g.bus.emit('chapter:changed', { index: i, title: CHAPTERS[i] });
    this.g.audio.setMusicMood(i === 1 || i === 2 ? 'tense' : i >= 3 ? 'resolve' : 'calm');
    if (i === 2) this.messageTimers.push(window.setTimeout(() => this.thought(this.station.power ? 'Morning. The station still has power, at least.' : 'Morning. Still no power: no light, no radio. The generator is behind the cabin.', 5000), 2500));
    this.refreshObjective();
  }

  complete(id: keyof typeof OBJECTIVES) {
    if (this.completed.has(id)) return;
    this.completed.add(id);
    this.g.bus.emit('objective:completed', { id });
    this.refreshObjective();
  }

  /** Hours (game time) from now until first light tomorrow. */
  private hoursUntilMorning(): number {
    return Math.max(0, (this.nextWake - this.g.env.time) / 60);
  }

  refreshObjective() {
    const g = this.g;
    const inv = g.inventory;
    const s = g.survival;
    let text = '';
    let hint = '';
    let why = '';
    let steps: ObjectiveStep[] = [];
    const st = this.station;
    const step = (label: string, done: boolean, detail?: string): ObjectiveStep => ({ label, done, detail: done ? undefined : detail });
    switch (this.chapter) {
      case 0:
        if (!this.completed.has('cabin') && !this.flags.leftLz && !(inv.wearing('parka') && inv.wearing('hat') && inv.handwear() !== 'bare')) {
          text = 'Put on the winter gear from the supply crate';
          why = 'You are here for three days of fieldwork. Get dressed for the cold first.';
          hint = 'The crate is here in the landing clearing';
          steps = [step('Parka', inv.wearing('parka')), step('Wool hat', inv.wearing('hat')), step('Gloves', inv.handwear() !== 'bare'), step('Flashlight', inv.has('flashlight'), '(optional)')];
        } else if (!this.completed.has('cabin')) {
          text = 'Follow the Station Trail to the ranger cabin';
          why = 'The cabin is your base: shelter, a stove and the station radio.';
          hint = 'The packed trail with red-topped marker stakes, leaving the clearing to the northeast';
        } else {
          text = 'Get warm: light the cabin stove';
          why = 'The cold is what kills out here. A warm cabin keeps you alive.';
          if (this.woodbox > 0 || inv.has('firewood')) hint = 'The wood stove is inside the cabin';
          else steps = [step('Fetch firewood', false, '(the woodpile by the door)'), step('Light the wood stove', false)];
        }
        break;
      case 1:
        if (!this.completed.has('broadcast')) {
          text = 'Listen to the emergency broadcast';
          why = 'The radio is crackling. Someone is trying to reach the station.';
          hint = 'The station radio is on the table inside';
        } else {
          // The same checks as the night itself (see overnight()).
          const hours = this.hoursUntilMorning();
          const fuelHours = this.stoveLit ? this.stoveFuel + (this.woodbox + inv.count('firewood')) * LOAD_HOURS : 0;
          const enough = this.stoveLit && fuelHours >= hours;
          text = this.flags.stormArrived || g.env.lightLevel() !== 'day' ? 'Wait out the blizzard: get ready for the night' : 'Get the cabin ready before the storm hits';
          why = 'Your pickup is cancelled and the power is out. Nobody can come tonight: get through to morning.';
          steps = [
            step('Keep the stove burning', this.stoveLit, '(it has gone out: light it again)'),
            step(`Firewood to last until morning: ${Math.floor(fuelHours)} of ${Math.ceil(hours)} h`, enough, `(${this.woodpile > 0 ? `${this.woodpile} armloads left on the woodpile by the door` : 'gather dead wood outside'})`),
            step('Water', s.hydration >= 55 || inv.water.liters >= 0.5, '(melt snow on the stove)'),
            step('Eat', s.energy >= 55, inv.has('food') ? '(ration bars in your pack)' : '(ration bars on the cabin shelf)'),
            step('Dry clothes', s.wetness < 30, '(change into the dry base layers)'),
            step('Emergency blanket', inv.has('blanket'), '(optional, on the crate in the cabin)'),
          ];
          hint = 'Then sleep on the bunk until morning';
        }
        break;
      case 2:
        if (!st.power) {
          text = 'Get the station power back on';
          why = 'Without power the radio is dead, and the radio is how you tell anyone you are here.';
          if (!st.gen.inspected) {
            steps = [step('Check the generator', false, '(behind the cabin)')];
          } else {
            steps = [
              step('Check the generator', true),
              step('Dig the snow out of the intake', !st.gen.snow),
              step('Fit a new spark plug', st.gen.plug, inv.has('sparkplug') ? '' : '(Equipment Shed, by the footbridge path)'),
              step(inv.has('fuel') || st.gen.fuelled ? 'Refuel the generator' : 'Find fuel and refuel the generator', st.gen.fuelled, inv.has('fuel') ? '' : '(Abandoned Research Camp, up the Old Survey Path)'),
              step('Pull-start the generator', false),
            ];
          }
        } else {
          text = 'Call for help on the station radio';
          why = 'Let Dispatch know you are stranded.';
          hint = 'The radio is on the table inside the cabin';
        }
        break;
      case 3: {
        if (this.completed.has('tower')) {
          text = 'Repair the relay and send a distress call';
          why = 'With the relay working, Dispatch will hear you and send the rescue helicopter.';
          hint = !this.tower.fuse && !inv.has('fuse') ? 'You need the spare fuse from the ranger cabin shelf' : !this.tower.fuelled && !inv.has('fuel') ? 'The hut generator needs a can of fuel from the Research Camp' : 'The control panel is inside the equipment hut';
          steps = [
            step('Fit the spare fuse', this.tower.fuse),
            step('Refuel the hut generator', this.tower.fuelled, inv.has('fuel') ? '' : '(a fuel can from the Research Camp)'),
            step('Restore relay power', this.tower.breaker, '(hut generator, then the breaker)'),
            step('Lock the emergency channel', this.tower.locked, this.flags.notesRead ? '(channel 4, from the station notes)' : '(the station notes in the cabin list it)'),
            step('Send the distress call', this.tower.transmitted),
          ];
          break;
        }
        const waiting = this.flightAt !== null && !this.tower.transmitted && this.heli === 'none';
        if (this.plan === 'rescue') {
          text = 'Get to Relay Tower 3 and call for rescue';
          why = 'Your plan: fix the relay so Dispatch can hear your distress call.';
          steps = [
            step('Topographic map', inv.has('map'), '(cabin table)'),
            step('Spare fuse', inv.has('fuse') || this.tower.fuse, '(cabin shelf)'),
            step('Fuel can for the relay hut generator', inv.has('fuel') || this.tower.fuelled, '(Abandoned Research Camp)'),
            step('Food and firewood for a second night', s.energy >= 55 || inv.has('food') || inv.has('cooked-meat') || inv.has('cooked-hare'), '(the helicopter may not fly until morning)'),
            step('Water for the climb', inv.water.liters >= 0.5),
            step('Cross the river', this.completed.has('river'), '(damaged footbridge, or the ford downstream)'),
            step('Climb to Relay Tower 3', false, '(east ridge)'),
          ];
          hint = this.completed.has('river') ? 'Climb the Ridge Switchbacks to the tower' : 'Change plan any time: pause menu, Objective';
          break;
        }
        if (this.plan === 'wait' && waiting) {
          const nights = this.nightsUntilFlight();
          text = nights > 0 ? `Wait it out: ${nights} more night${nights === 1 ? '' : 's'} until the welfare flight` : 'The welfare flight comes today: be at the landing clearing';
          why = `Your plan: stay alive at the cabin until day ${Math.floor(this.flightAt! / 1440) + 1}, about ${hhmm(this.flightAt!)}.`;
          const hours = this.hoursUntilMorning();
          const fuelHours = this.stoveLit ? this.stoveFuel + (this.woodbox + inv.count('firewood')) * LOAD_HOURS : 0;
          steps = nights > 0
            ? [
                step(`Firewood for tonight: ${Math.floor(fuelHours)} of ${Math.ceil(hours)} h`, fuelHours >= hours, this.woodpile > 0 ? `(${this.woodpile} armloads on the woodpile)` : '(fell dead spruce with the hatchet)'),
                step('Food', s.energy >= 55 || inv.has('food') || inv.has('cooked-meat') || inv.has('cooked-hare'), '(snare hares, or hunt with the station rifle, and cook it)'),
                step('Water', s.hydration >= 55 || inv.water.liters >= 0.5, '(melt snow on the stove)'),
                step('Sleep on the bunk when it gets dark', false),
              ]
            : [step('Walk down the Station Trail to the landing clearing', this.completed.has('lzReturn'))];
          hint = 'Change plan any time: pause menu, Objective';
          break;
        }
        if (this.plan === 'sled') {
          text = 'Repair the old snowmachine and ride out';
          why = 'Your plan: get yourself out along the Winter Trail. Nobody will know where you are.';
          steps = [
            step('Find the snowmachine', st.sled.inspected, '(Abandoned Research Camp)'),
            step('Fit a new spark plug', st.sled.plug, inv.has('sparkplug') ? '' : '(Equipment Shed)'),
            step('Refuel the tank', st.sled.fuelled, inv.has('fuel') ? '' : '(a fuel can from the Research Camp)'),
            step('Ride out the Winter Trail in daylight, out of the storm', false),
          ];
          hint = 'Change plan any time: pause menu, Objective';
          break;
        }
        text = 'Choose how to get out';
        why = 'Dispatch cannot hear you: Relay Tower 3 is down. Fix it to call for rescue, or pick another way home.';
        hint = 'Pause menu, Objective: pick a plan';
        steps = [
          { label: 'Fix Relay Tower 3 and call for rescue', kind: 'option', detail: '(east ridge, across the river)' },
          { ...step('Topographic map', inv.has('map'), '(cabin table)'), sub: true },
          { ...step('Spare fuse', inv.has('fuse') || this.tower.fuse, '(cabin shelf)'), sub: true },
          { ...step('Fuel can for the relay hut generator', inv.has('fuel') || this.tower.fuelled, '(Abandoned Research Camp)'), sub: true },
          { ...step('Food and firewood for a second night', s.energy >= 55 || inv.has('food') || inv.has('cooked-meat') || inv.has('cooked-hare'), '(the helicopter may not fly until morning)'), sub: true },
          { ...step('Water for the climb', inv.water.liters >= 0.5), sub: true },
          { ...step('Cross the river', this.completed.has('river'), '(damaged footbridge, or the ford downstream)'), sub: true },
        ];
        if (waiting) {
          const nights = this.nightsUntilFlight();
          steps.push({ label: `Or wait it out: the welfare flight, day ${Math.floor(this.flightAt! / 1440) + 1} about ${hhmm(this.flightAt!)}`, kind: 'option', detail: nights > 0 ? `(${nights} more night${nights === 1 ? '' : 's'}: firewood, food and water for each)` : '(today, at the landing clearing)' });
        }
        if (st.sled.inspected) {
          steps.push(
            { label: 'Or ride the old snowmachine out the Winter Trail', kind: 'option', detail: '(Abandoned Research Camp)' },
            { ...step('New spark plug fitted', st.sled.plug, inv.has('sparkplug') ? '' : '(Equipment Shed)'), sub: true },
            { ...step('Tank refuelled', st.sled.fuelled, inv.has('fuel') ? '' : '(a fuel can)'), sub: true },
          );
        }
        if (this.completed.has('river')) hint = 'Climb the Ridge Switchbacks to the tower';
        break;
      }
      case 4: {
        const zone = this.heliZone === 'lz' ? 'the landing clearing' : 'Ridge Meadow';
        const reached = this.heliZone === 'lz' ? this.completed.has('lzReturn') : this.completed.has('meadow');
        if (this.heli === 'grounded' && this.heldOver) {
          const hours = this.hoursUntilMorning();
          const fuelHours = this.stoveLit ? this.stoveFuel + (this.woodbox + inv.count('firewood')) * LOAD_HOURS : 0;
          text = 'Survive a second night: the helicopter flies at first light';
          why = 'Rescue is coming, but nothing can fly through the front tonight.';
          steps = [
            step('Shelter for the night', false, '(the ranger cabin and its stove, or the unheated relay hut)'),
            step(`Firewood for the cabin stove: ${Math.floor(fuelHours)} of ${Math.ceil(hours)} h`, fuelHours >= hours, this.woodpile > 0 ? `(${this.woodpile} armloads left on the woodpile)` : '(dead wood: fell a dead spruce with the hatchet)'),
            step('Eat', s.energy >= 55, '(cook meat or hare, or a ration bar)'),
            step('Water', s.hydration >= 55 || inv.water.liters >= 0.5, '(melt snow on a stove)'),
            step('Dry clothes', s.wetness < 30),
          ];
          hint = 'Then sleep until morning, and be at Ridge Meadow when the rotors come';
        } else if (this.heli === 'grounded') {
          text = g.env.grounded() ? 'Shelter until the storm clears' : 'Stay sheltered until daylight';
          why = 'Rescue is coming once the weather lets it fly.';
          hint = 'The helicopter cannot fly yet. The equipment hut and the cabin are shelter';
        } else if (!reached) {
          text = `Reach ${zone} for pickup`;
          why = 'The helicopter is coming. Be where it can land.';
          hint = this.heliZone === 'lz' ? 'Down the Station Trail, where you were dropped off' : 'About 160 m south along the Ridge Trail';
        } else if (this.heli === 'inbound') {
          text = 'Stay warm until the helicopter arrives';
          why = 'Almost there. Do not let the cold get you now.';
          hint = inv.has('flare') ? 'Keep a flare ready for when it is overhead' : 'Your flashlight can signal it (F, three flashes)';
        } else {
          text = this.heli === 'landed' ? 'Board the helicopter' : 'Signal the helicopter';
          why = this.heli === 'landed' ? '' : 'The crew has to see you before it can land.';
          hint = this.heli === 'circling' ? (inv.has('flare') ? 'Light a flare from your hotbar, or flash your light three times (F)' : 'No flare: flash your light three times (F)') : '';
        }
        break;
      }
    }
    if (this.station?.riding) {
      text = 'Follow the Winter Trail west toward the highway';
      hint = 'Stay on the packed trail';
      why = 'You are getting yourself out. Nobody knows you left.';
      steps = [];
    }
    g.hud.setObjective(`Chapter ${this.chapter + 1} of ${CHAPTERS.length} · ${CHAPTERS[this.chapter]}`, text, hint, steps, why);
  }

  /** The way out can be chosen once Dispatch has been heard, until a flight is on its way or the ride has begun. */
  choiceOpen(): boolean {
    return this.chapter === 3 && !this.tower.transmitted && this.heli === 'none' && !this.station?.riding && !this.ending;
  }

  /** Sets the plan (from the decision dialog or the Objective page). */
  choosePlan(plan: Plan) {
    if (!this.choiceOpen() && plan !== 'undecided') return;
    this.plan = plan;
    const names = { rescue: 'Fix Relay Tower 3 and call for rescue', wait: 'Wait it out for the welfare flight', sled: 'Ride out on the old snowmachine', undecided: '' };
    if (plan !== 'undecided') this.g.hud.notify(`Plan: ${names[plan]}`, 'info', 3500);
    this.refreshObjective();
  }

  /** After the radio call: the three ways out, as a decision. */
  private offerPlan() {
    const g = this.g;
    if (!this.choiceOpen() || this.plan !== 'undecided') return;
    if (g.state !== 'playing' || g.modals.open) {
      this.messageTimers.push(window.setTimeout(() => this.offerPlan(), 1500));
      return;
    }
    const day = this.flightAt !== null ? Math.floor(this.flightAt / 1440) + 1 : 4;
    g.pauseForModal();
    const pick = (p: Plan) => () => {
      g.resumeFromModal();
      this.choosePlan(p);
    };
    g.modals.dialog('Choose your way out', [
      'Dispatch cannot hear you. Nobody knows you are alive out here. How do you get home?',
      'You can change your mind later from the pause menu (Objective).',
    ], [
      ['Rescue', 'cross the river, fix Relay Tower 3, send a distress call'],
      ['Wait it out', `stay at the cabin until the welfare flight on day ${day}`],
      ['Self-rescue', 'repair the old snowmachine at the Research Camp and ride out'],
    ], [
      { label: 'Fix the relay and call for rescue', primary: true, action: pick('rescue') },
      { label: `Dig in and wait for the day ${day} flight`, action: pick('wait') },
      { label: 'Repair the snowmachine and ride out', action: pick('sled') },
      { label: 'Decide later', action: pick('undecided') },
    ]);
  }

  /** Where the current objective sends you, for the map (null when it is right here or undecided). */
  objectiveTarget(): { x: number; z: number; label: string } | null {
    const g = this.g;
    const inv = g.inventory;
    const st = this.station;
    const at = (id: string, label?: string) => {
      const l = landmark(id);
      return { x: l.x, z: l.z, label: label ?? l.name };
    };
    if (st?.riding) return at('trailhead', 'Winter Trail');
    switch (this.chapter) {
      case 0:
        if (!this.completed.has('cabin') && !this.flags.leftLz && !(inv.wearing('parka') && inv.wearing('hat') && inv.handwear() !== 'bare')) return at('lz', 'Supply crate');
        return at('cabin');
      case 1:
        return at('cabin');
      case 2:
        if (!st.power && st.gen.inspected && !st.gen.plug && !inv.has('sparkplug')) return at('shed', 'Equipment Shed: spark plug');
        if (!st.power && st.gen.inspected && !st.gen.fuelled && !inv.has('fuel')) return at('camp', 'Research Camp: fuel');
        return at('cabin', st.power ? 'Ranger Cabin: radio' : 'Generator, behind the cabin');
      case 3: {
        if (this.completed.has('tower')) return at('tower');
        if (this.plan === 'rescue') {
          if (!inv.has('map') && !this.completed.has('map')) return at('cabin', 'Ranger Cabin: map');
          if (!inv.has('fuse') && !this.tower.fuse) return at('cabin', 'Ranger Cabin: spare fuse');
          if (!inv.has('fuel') && !this.tower.fuelled) return at('camp', 'Research Camp: fuel');
          return at('tower');
        }
        if (this.plan === 'wait') return this.nightsUntilFlight() === 0 ? at('lz', 'Landing Clearing: welfare flight') : at('cabin');
        if (this.plan === 'sled') {
          if (!st.sled.plug && !inv.has('sparkplug')) return at('shed', 'Equipment Shed: spark plug');
          if (!st.sled.fuelled && !inv.has('fuel')) return at('camp', 'Research Camp: fuel');
          return at(st.sled.running ? 'trailhead' : 'camp', st.sled.running ? 'Winter Trail' : 'Research Camp: snowmachine');
        }
        return null;
      }
      case 4: {
        const zone = this.heliZone === 'lz' ? 'lz' : 'meadow';
        if (this.heli === 'grounded') return this.completed.has('tower') && !this.heldOver ? at('tower', 'Relay hut: shelter') : at('cabin', 'Shelter: Ranger Cabin');
        return at(zone, `${landmark(zone).name}: pickup`);
      }
    }
    return null;
  }

  /** The whole road home, for the pause menu's Objective page. */
  goalView(): GoalView {
    const c = this.completed;
    const t = this.tower;
    const st = this.station;
    const mark = (done: boolean, list: GoalStep[]) => (done ? 'done' : list.some((x) => x.state === 'now') ? 'todo' : 'now') as GoalStep['state'];
    const steps: GoalStep[] = [];
    const add = (label: string, done: boolean, detail?: string) => steps.push({ label, detail, state: mark(done, steps) });
    add('Put on the winter gear and walk to the ranger cabin', c.has('cabin'));
    add('Light the stove and answer the station radio', c.has('fire') && c.has('broadcast'));
    add('Get through the first night of the blizzard', c.has('night'), 'firewood, water, food, dry clothes, then sleep');
    add('Get the station generator running', st.power || c.has('generator'), 'clear the intake, fit a spark plug, bring fuel from the Research Camp');
    add('Try to call for help on the station radio', c.has('contact') || this.flags.contactTried);
    const before = steps.some((x) => x.state === 'now');
    const way = (plan: GoalWay['plan'], name: string, text: string, list: [string, boolean][], note?: string): GoalWay => {
      const out: GoalStep[] = [];
      for (const [label, done] of list) out.push({ label, state: before ? 'todo' : mark(done, out) });
      return { plan, name, text, steps: out, note, chosen: this.plan === plan };
    };
    const ways: GoalWay[] = [
      way('rescue', 'Rescue', 'The safest way home: get a distress call out and be flown out.', [
        ['Bring the map, the spare fuse and a can of fuel', (this.g.inventory.has('map') || c.has('map')) && (this.g.inventory.has('fuse') || t.fuse) && (this.g.inventory.has('fuel') || t.fuelled)],
        ['Cross the river and climb to Relay Tower 3 on the east ridge', c.has('tower')],
        ['Refuel the hut generator, fit the fuse and send the distress call', t.transmitted],
        ['Survive until the helicopter can fly', this.heli !== 'none' && this.heli !== 'grounded'],
        ['Signal it at Ridge Meadow and climb aboard', c.has('board')],
      ]),
      way('wait', 'Wait it out', 'Nothing can fly to you for days. If you can keep yourself alive at the cabin until then, a welfare flight checks the landing clearing on day 4.', [
        [this.flightAt !== null ? `Get through every night until the flight (${this.nightsUntilFlight()} still to go)` : 'Get through every night until day 4', this.flightAt !== null && this.nightsUntilFlight() === 0],
        ['Be at the landing clearing and signal it', c.has('board') && this.heliZone === 'lz'],
      ], 'Long and hard: the station has about two days of food and firewood. Fell dead trees, set snares and hunt to last.'),
      way('sled', 'Self-rescue', 'Leave on your own. Nobody will know where you are.', [
        ['Repair the old snowmachine at the Research Camp (spark plug, fuel)', c.has('sled')],
        ['Ride out along the Winter Trail, in daylight and out of the storm', c.has('ride')],
      ], 'Risky: the assessment counts leaving without telling anyone against you.'),
    ];
    return {
      lead: 'Get home alive. A blizzard has cut you off at a remote station: your pickup is cancelled, the power is out, and nobody can hear you. Survive the storm, get word out, and get out safely.',
      steps,
      ways,
      canChoose: this.choiceOpen(),
      after: 'Every choice you make (clothing, fire, water, food, the risks you take) is recorded. The survival assessment at the end scores how well you prepared and what to do differently.',
    };
  }

  private discover(id: string) {
    if (this.discovered.has(id)) return;
    this.discovered.add(id);
    const l = LANDMARKS.find((x) => x.id === id);
    if (l && id !== 'lz') this.g.hud.notify(`Discovered: ${l.name}`);
  }

  /* ------------------------------------------------------- Pack slots */
  /** Why `n` of `id` cannot be taken, as a full sentence (for a notice). */
  packFullText(id?: string, n = 1): string {
    const inv = this.g.inventory;
    if (id && inv.noRoom(id, n) === 'weight')
      return `Too heavy: you are carrying ${inv.weight().toFixed(1)} of the ${MAX_CARRY} kg you can manage, and the ${ITEMS[id].name.toLowerCase()} weighs ${(ITEMS[id].weight * n).toFixed(1)} kg. Drop something (select it, then Q) first.`;
    return `Your pack is full: all ${PACK_SLOTS} slots are taken. Select an item (1–9) and press Q to drop it first.`;
  }

  /** Prompt text when `n` of `id` cannot be taken, or null if they can. */
  cantTake(id: string, n = 1): string | null {
    const why = this.g.inventory.noRoom(id, n);
    if (!why) return null;
    return why === 'weight' ? `${ITEMS[id].name}: too heavy to carry with your load (press Q to drop something)` : `${ITEMS[id].name}: your pack is full (press Q to drop something)`;
  }

  /**
   * Puts items in the pack; if it is full, sets them down at your feet instead
   * (nothing is lost) and says so. Returns true if they went in the pack.
   */
  give(id: string, n: number, source: string): boolean {
    const inv = this.g.inventory;
    const fit = inv.roomFor(id, n);
    if (fit > 0) inv.add(id, fit, source);
    if (fit === n) return true;
    const why = inv.noRoom(id, n - fit) === 'weight' ? 'too heavy to carry as well' : 'no room in your pack';
    this.spawnDropped(id, n - fit, {});
    this.g.hud.notify(`${fit > 0 ? `You took ${fit}; the rest is` : `It is`} ${why}: ${ITEMS[id].name.toLowerCase()}${n - fit > 1 ? ` ×${n - fit}` : ''} on the ground at your feet. Drop something (select it, then Q) to pick it up.`, 'alert', 7000);
    return false;
  }

  /** Drops `n` of a carried item on the ground in front of you, keeping its state. */
  drop(id: string, n: number): string | null {
    const g = this.g;
    const inv = g.inventory;
    if (!inv.has(id)) return null;
    n = Math.max(1, Math.min(n, inv.count(id)));
    const state: DropState = {};
    if (id === 'flashlight') {
      if (inv.flashlightOn) inv.toggleFlashlight();
      state.charge = inv.flashlightCharge;
    }
    if (id === 'water') state.water = { ...inv.water };
    inv.remove(id, n, 'dropped');
    this.spawnDropped(id, n, state);
    g.audio.pickup();
    return `Dropped: ${ITEMS[id].name}${n > 1 ? ` ×${n}` : ''}`;
  }

  private dropCount = 0;
  /** Placed pickups already taken, and every placed pickup's model (for checkpoints). */
  private taken = new Set<string>();
  private placedModels = new Map<string, THREE.Object3D>();
  /** Items lying where they were set down (for checkpoints). */
  private droppedItems = new Map<string, { id: string; n: number; pos: [number, number, number]; state: DropState }>();

  /** A pickup lying where it was set down (in front of you, on whatever is there). */
  private spawnDropped(id: string, n: number, state: DropState, savedPos?: [number, number, number]) {
    const g = this.g;
    const fwd = new THREE.Vector3();
    g.camera.getWorldDirection(fwd);
    fwd.y = 0;
    if (fwd.lengthSq() < 1e-4) fwd.set(0, 0, -1);
    fwd.normalize();
    const side = new THREE.Vector3(-fwd.z, 0, fwd.x);
    const k = this.dropCount++;
    const pos = g.player.position.clone().addScaledVector(fwd, 0.75).addScaledVector(side, ((k % 3) - 1) * 0.25);
    // Keep it on this side of a wall: if the spot is inside a collider, set it down at your feet.
    if (g.world.collision.resolve(pos.x, pos.z, 0.12, pos.y + 0.2, pos.y + 1.2).hit) pos.copy(g.player.position);
    pos.y = g.player.position.y + 0.3;
    if (savedPos) pos.set(...savedPos);
    const iid = `dropped-${k}`;
    let left = n;
    const record = { id, n, pos: [pos.x, pos.y, pos.z] as [number, number, number], state };
    this.droppedItems.set(iid, record);
    const at = pos.clone();
    void makeItemModel(id, g.assets).then((model) => {
      model.position.copy(pos);
      model.rotation.y = Math.random() * Math.PI * 2;
      this.itemGroup.add(model);
      at.y += settle(model, (x, z) => g.world.groundHeight(x, z), 'rest', [g.world.structures.group, this.itemGroup], 1.2) + 0.05;
      g.interactions.add({
        id: iid,
        position: at,
        radius: 0.3,
        object: model,
        enabled: () => true,
        prompt: () => (g.inventory.roomFor(id, left) > 0 ? null : this.cantTake(id, 1)) ?? `Pick up ${ITEMS[id].name}${left > 1 ? ` ×${left}` : ''}`,
        action: () => {
          const inv = g.inventory;
          const hadWater = inv.has('water');
          // As many as fit; the rest stay on the ground.
          const k = inv.roomFor(id, left);
          if (k <= 0 || !inv.add(id, k, 'picked-up')) {
            g.hud.notify(this.packFullText(id), 'alert', 5000);
            return;
          }
          if (state.charge !== undefined) inv.flashlightCharge = state.charge;
          if (state.water && !hadWater) inv.water = { ...state.water };
          g.audio.pickup();
          left -= k;
          record.n = left;
          if (left <= 0) this.droppedItems.delete(iid);
          g.hud.notify(`${ITEMS[id].name}${k > 1 ? ` ×${k}` : ''} added to backpack${left > 0 ? ` · ${left} left on the ground (${inv.noRoom(id) === 'weight' ? 'too heavy' : 'pack full'})` : ''}`);
          if (left > 0) return;
          g.interactions.remove(iid);
          model.removeFromParent();
        },
      });
    });
  }

  private onPickup(item: string) {
    if (['parka', 'hat', 'gloves', 'flashlight', 'compass'].includes(item)) {
      this.flags.crateChecked = true;
      this.refreshObjective();
    }
    if (item === 'map') {
      this.complete('map');
      this.thought('A printed map. It will not show where I am, but the trails and landmarks are here. M to read it.', 5500);
    }
    if (item === 'fuse') this.complete('fuse');
    if (item === 'compass') this.g.hud.notify('Press G to raise the compass');
    if (item === 'flashlight') this.g.hud.notify('Press F to toggle the flashlight');
    if (item === 'parka') this.thought('Much better. The shell sheds the snow, too.', 3000);
    if (item === 'axe') this.thought('A hatchet. The grey, barkless spruce are long dead. Firewood, still standing.', 5000);
    if (item === 'firekit') this.g.hud.notify('Matches and tinder: use from the hotbar to build a fire. Gather kindling and firewood first.', 'info', 6000);
    if (item === 'snare') this.thought('Snare wire. Hares keep to their own packed runs through the spruce.', 4500);
    if (item === 'mittens') this.thought(this.g.inventory.has('gloves') ? 'Proper mittens. Warmer than the gloves, but clumsy. I can swap them from the hotbar.' : 'Proper mittens. Warmer than gloves.', 5000);
    if (item === 'rifle') this.thought('The station rifle, wiped dry of oil for the cold, and unloaded. Press its number to carry it ready, R to load. Only a shot I am sure of.', 7000);
    if (item === 'ammo') this.g.hud.notify(`${AMMO_FOUND} rifle cartridges. There are no more at the station.`, 'info', 5000);
    if ((item === 'mittens' || item === 'gloves') && this.frostTimer >= 0) this.recordFrost('warmed', `putting on ${item}`);
  }

  private useCabinRadio() {
    const g = this.g;
    if (!this.flags.broadcastStarted) {
      this.startBroadcast();
      return;
    }
    if (!this.completed.has('broadcast')) return;
    if (!this.station.power) {
      this.thought('Dead. No power to the station. The generator is out back, behind the cabin.', 4000);
      return;
    }
    if (!this.flags.contactTried) {
      this.contactAttempt();
      return;
    }
    g.audio.setStatic(0.6);
    this.messageTimers.push(window.setTimeout(() => g.audio.setStatic(0), 1500));
    this.thought(this.tower.transmitted ? 'Dispatch has my call. Now get to the pickup.' : 'Only static. They still cannot hear me: the relay is down.', 3500);
  }

  /** Chapter 2: the emergency broadcast, the cancelled pickup, then the station goes dark. */
  startBroadcast() {
    const g = this.g;
    if (this.flags.broadcastStarted) return;
    this.flags.broadcastStarted = true;
    this.flags.radioTried = true;
    if (this.chapter < 1) this.setChapter(1);
    g.audio.setStatic(0.8);
    const lines = [
      ['Weather Radio', '...emergency broadcast. The National Weather Service has issued a Blizzard Warning for the Caribou Fork area, in effect now until early tomorrow morning...', 6000],
      ['Weather Radio', '...the storm is arriving hours earlier than forecast. Whiteout conditions and dangerous wind chills. Do not travel...', 5500],
      ['Dispatch', 'Caribou Fork, Dispatch. All aircraft are grounded. Your pickup is cancelled until further notice. Shelter in place and check in on the hour, starting at...', 6500],
    ] as const;
    lines.forEach(([sp, t, ms], i) => this.say(sp, t, ms, 'radio', [0, 6.2, 12][i]));
    this.messageTimers.push(window.setTimeout(() => {
      // Communications go dark: the station loses power mid-call.
      g.audio.setStatic(0);
      this.station.setPower(false);
      g.hud.notify('The radio and the light go dead', 'alert', 5000);
      this.complete('broadcast');
      this.refreshObjective();
    }, 18000));
    this.say('You', 'Power is gone. The radio too. Whatever happens tonight, I am on my own until this blows over.', 5500, 'thought', 20);
  }

  /** Chapter 3: with power back, try to reach Dispatch. They can be heard, but cannot hear you. */
  private contactAttempt() {
    const g = this.g;
    this.flags.contactTried = true;
    const flight = Math.max(WELFARE_FLIGHT, g.env.time + 90);
    this.flightAt = flight;
    g.audio.setStatic(0.7);
    this.say('You', 'Dispatch, Dispatch, this is Caribou Fork station. Do you copy?', 4000, 'thought', 0);
    this.say('Dispatch', '...all stations, Dispatch. Relay Three is still down. We cannot hear field stations east of the river...', 6000, 'radio', 4.5);
    this.say('Dispatch', `...Caribou Fork, if you can hear this: we cannot hear you. The front has stalled over the pass and nothing can fly to you for days. If you are safe at the station, stay there: the first welfare flight will check your landing clearing on day ${Math.floor(flight / 1440) + 1}, about ${hhmm(flight)}.`, 8500, 'radio', 11);
    this.messageTimers.push(window.setTimeout(() => {
      g.audio.setStatic(0);
      this.complete('contact');
      if (this.chapter < 3) this.setChapter(3);
      else this.refreshObjective();
    }, 19000));
    this.say('You', 'Days. The food and firewood here will not last that long. Without Relay Three they cannot hear me: fix it and call them myself, or dig in and wait.', 7000, 'thought', 20.5);
    this.messageTimers.push(window.setTimeout(() => this.offerPlan(), 28000));
  }

  /** The generator is running again. */
  onPowerRestored() {
    this.complete('generator');
    this.thought('Lights. That means the radio has power too.', 3500);
    this.refreshObjective();
  }

  /** Self-Rescue: the snowmachine reached the end of the Winter Trail on the map. */
  finishRide() {
    const g = this.g;
    if (this.ending) return;
    this.ending = true;
    this.complete('ride');
    const ex = g.env.exposure();
    const wc = windChillC(ex.airC, ex.windKmh + SLED_MAX * 3.6);
    const rec = g.decisions.record('way-out', 'rode-out', { ridingWindChill: wc, contactMade: this.contactMade });
    g.decisions.link(rec.id, `Rode out on the Winter Trail at ${g.env.clock()}. Wind chill at riding speed about ${Math.round(wc)} °C.`, 'immediate');
    const told = this.contactMade ? 'Dispatch knew you were at the station, but not that you had left.' : 'Nobody knew you had left: had the machine broken down on the trail, no one would have known where to look.';
    g.endMission('self-rescue', `You got the station's old snowmachine running and rode out along the Winter Trail toward the highway at ${g.env.clock()}. At riding speed in ${Math.round(ex.airC)} °C air, the wind chill on your face was about ${Math.round(wc)} °C. ${told}`);
  }

  /* ---------------------------------------------------------------- Stove */
  private stovePrompt(): string {
    const inv = this.g.inventory;
    if (!this.stoveLit) {
      if (this.woodbox > 0) return 'Light the wood stove';
      if (inv.has('firewood')) return 'Load firewood and light the stove';
      return 'Wood stove (no firewood: the woodpile is outside)';
    }
    if (inv.has('firewood')) return `Add firewood (about ${Math.round(this.stoveFuel)} h left)`;
    return `Wood stove: about ${Math.max(0, Math.round(this.stoveFuel))} h of fuel left`;
  }

  private useStove() {
    const g = this.g;
    const inv = g.inventory;
    if (!this.stoveLit) {
      if (this.woodbox > 0) this.woodbox--;
      else if (inv.has('firewood')) inv.remove('firewood', 1, 'used');
      else {
        this.thought('The wood box is empty. The woodpile is outside, by the door.', 3500);
        return;
      }
      this.stoveLit = true;
      this.stoveFuel += LOAD_HOURS;
      g.audio.crackle(0.6);
      g.hud.notify(`Stove lit · about ${Math.round(this.stoveFuel)} h of fuel`);
      this.complete('fire');
      this.refreshObjective();
      if (!this.flags.broadcastStarted) this.messageTimers.push(window.setTimeout(() => this.startBroadcast(), 2500));
      return;
    }
    if (inv.has('firewood')) {
      inv.remove('firewood', 1, 'used');
      this.stoveFuel += LOAD_HOURS;
      g.audio.crackle(0.5);
      g.hud.notify(`Firewood added · about ${Math.round(this.stoveFuel)} h of fuel`);
      this.refreshObjective();
      return;
    }
    this.thought(`About ${Math.max(0, Math.round(this.stoveFuel))} hours of fuel left. More wood is stacked outside.`, 3500);
  }

  private meltOnWoodStove() {
    const g = this.g;
    g.pauseForModal();
    g.screens.setFade(1, 0.5);
    window.setTimeout(() => {
      g.env.skip(20);
      this.passTime(20 / 60);
      g.inventory.water.liters = 1;
      g.inventory.water.treated = true;
      this.warmWater = 1;
      this.recordMelt('wood stove');
      g.screens.setFade(0, 0.8);
      g.resumeFromModal();
      g.hud.notify(`Melted a liter of snow on the stove · ${g.env.clock()}`);
    }, 550);
  }

  private burnFuel(hours: number) {
    if (!this.stoveLit) return;
    this.stoveFuel -= hours;
    if (this.stoveFuel <= 0) {
      this.stoveFuel = 0;
      if (this.woodbox > 0) {
        this.woodbox--;
        this.stoveFuel = LOAD_HOURS;
        return;
      }
      this.stoveLit = false;
      this.g.hud.notify('The stove has burned down');
      this.refreshObjective();
    }
  }

  /* ------------------------------------------------------------- Resting */
  /** Resting now means sleeping through to first light (night or blizzard). */
  private restIsOvernight(): boolean {
    const env = this.g.env;
    // Only in the afternoon or evening before that morning (the pre-dawn dark after waking is not bedtime).
    return env.time < this.nextWake - 30 && env.time > this.nextWake - 20 * 60 && (env.lightLevel() !== 'day' || env.grounded());
  }

  private restDialog(where: 'cabin' | 'hut') {
    const g = this.g;
    const env = g.env;
    const inv = g.inventory;
    const s = g.survival;
    g.pauseForModal();
    if (!this.restIsOvernight()) {
      const options = [
        { label: 'Rest 30 minutes', primary: true, action: () => this.shortRest(30) },
        { label: 'Keep going', action: () => g.resumeFromModal() },
      ];
      // Waiting for tomorrow's flight: the night can only be slept once it is dark.
      const toDusk = Math.round(env.minutesUntilDark()) - 25;
      if ((this.heldOver || this.awaitingWelfare()) && toDusk > 30) options.splice(1, 0, { label: `Rest until dusk (about ${Math.round(toDusk / 60)} h; the stove keeps burning)`, primary: false, action: () => this.shortRest(toDusk) });
      const facts: [string, string][] = [['Time', env.clock()], ['Until dark', `${Math.max(0, Math.round(env.minutesUntilDark()))} min`]];
      const text = ['Resting restores your strength, but daylight is short. In December the sun is up for only about five and a half hours here.'];
      if (where === 'cabin' && this.awaitingWelfare() && env.time < this.flightAt! - WELFARE_WAIT) {
        const nights = this.nightsUntilFlight();
        text.push(`Dispatch's welfare flight is due on day ${Math.floor(this.flightAt! / 1440) + 1}, about ${hhmm(this.flightAt!)}: ${nights} more night${nights === 1 ? '' : 's'} to get through. Every one of them needs firewood, food and water.`);
        facts.push(['Welfare flight', `day ${Math.floor(this.flightAt! / 1440) + 1}, about ${hhmm(this.flightAt!)}`]);
      } else if (where === 'cabin' && this.flightAt !== null && this.heli === 'none' && !this.tower.transmitted && env.time < this.flightAt) {
        const fuelHours = this.stoveLit ? this.stoveFuel + this.woodbox * LOAD_HOURS + inv.count('firewood') * LOAD_HOURS : 0;
        const waitH = (this.flightAt - env.time) / 60;
        text.push(fuelHours >= waitH ? `Dispatch's flight is due at about ${hhmm(this.flightAt)}. You have firewood enough to keep the cabin warm until then.` : `Dispatch's flight is due at about ${hhmm(this.flightAt)}, about ${Math.round(waitH)} hours away. ${this.stoveLit ? 'The stove will burn out before then' : 'The stove is cold'}: lay in more firewood first, or the cabin will be freezing by the time the helicopter comes.`);
        facts.push(['Welfare flight', `about ${hhmm(this.flightAt)} at the landing clearing`], ['Stove', this.stoveLit ? `lit · fuel for about ${Math.round(fuelHours)} h (counting wood you carry)` : 'not lit']);
        options.splice(1, 0, { label: `Stay put and wait for the flight (until about ${hhmm(this.flightAt)})`, primary: false, action: () => this.waitForFlight() });
      }
      g.modals.dialog('Rest a while', text, facts, options);
      return;
    }
    const hours = this.hoursUntilMorning();
    const fuelHours = where === 'cabin' && this.stoveLit ? this.stoveFuel + this.woodbox * LOAD_HOURS : 0;
    const facts: [string, string][] = [
      ['Time', `${env.clock()} · ${env.condition()}`],
      ['Night ahead', `about ${Math.round(hours)} hours until first light`],
      ['Stove', where === 'hut' ? 'none in the hut' : this.stoveLit ? `lit · fuel for about ${Math.round(fuelHours)} h${inv.has('firewood') ? ` (+${inv.count('firewood') * LOAD_HOURS} h you are carrying: add it first)` : ''}` : 'not lit'],
      ['Clothing', s.wetness > 30 ? `damp (${Math.round(s.wetness)}% wet)` : 'dry'],
      ['Food & water', `${s.energy >= 55 ? 'fed' : 'hungry'} · ${s.hydration >= 55 || inv.water.liters >= 0.5 ? 'water on hand' : 'thirsty, little water'}`],
    ];
    const options = [
      { label: 'Sleep until first light', primary: true, action: () => this.overnight(where, false) },
      { label: 'Not yet', action: () => g.resumeFromModal() },
    ];
    if (where === 'cabin' && inv.has('campstove')) options.splice(1, 0, { label: 'Leave the camp stove burning for extra heat', primary: false, action: () => this.overnight(where, true) });
    g.modals.dialog(
      where === 'hut' ? 'Wait out the night' : env.lightLevel() === 'day' ? 'Wait out the storm' : 'Bed down for the night',
      [where === 'cabin' ? `Wind hammers the walls.${env.lightLevel() === 'day' ? ' The blizzard will last into the night, and darkness comes early.' : ''} Whatever you have ready now is what you will have until morning.` : 'The equipment hut keeps the wind off, but there is no heat.'],
      facts,
      options,
    );
  }

  private shortRest(minutes: number) {
    const g = this.g;
    g.screens.setFade(1, 0.6);
    window.setTimeout(() => {
      g.env.skip(minutes);
      this.passTime(minutes / 60);
      const s = g.survival;
      s.stamina = 100;
      if (this.stoveLit) s.warmth = Math.min(100, s.warmth + 25);
      s.energy = Math.max(0, s.energy - minutes * 0.04);
      s.hydration = Math.max(0, s.hydration - minutes * 0.06);
      g.bus.emit('player:rested', { minutes, where: 'cabin' });
      g.screens.setFade(0, 1.0);
      g.resumeFromModal();
      g.hud.notify(`Rested ${minutes} minutes · ${g.env.clock()}`);
    }, 700);
  }

  /** Waiting for Dispatch's welfare flight (no distress call has changed the plan). */
  private awaitingWelfare(): boolean {
    return this.flightAt !== null && this.heli === 'none' && !this.tower.transmitted;
  }

  /** Nights still to sleep before the welfare flight (0 on the morning it comes). */
  nightsUntilFlight(): number {
    if (this.flightAt === null) return 0;
    // Each night ends at the next wake-up; the flight comes the morning after the last one.
    let n = 0;
    for (let wake = this.nextWake; wake <= this.flightAt; wake += 24 * 60) n++;
    return n;
  }

  /** Sheltered route: the last few hours in the cabin until the welfare flight is due (offered only on its morning). */
  private waitForFlight() {
    this.flushStory();
    const g = this.g;
    const inv = g.inventory;
    const s = g.survival;
    if (this.flightAt === null) return;
    const minutes = Math.max(0, this.flightAt - g.env.time);
    const hours = minutes / 60;
    if (this.stoveLit) while (inv.has('firewood')) {
      inv.remove('firewood', 1, 'used');
      this.stoveFuel += LOAD_HOURS;
    }
    const fuelHours = this.stoveLit ? this.stoveFuel + this.woodbox * LOAD_HOURS : 0;
    const fuelShare = hours > 0 ? Math.min(1, fuelHours / hours) : 1;
    this.cancelMessages();
    g.screens.setFade(1, 1.0);
    window.setTimeout(() => {
      const warmthEnd = Math.max(8, Math.min(90, 30 + 55 * fuelShare + (s.wetness < 30 ? 5 : -12) + inv.insulation() * 12));
      s.warmth = Math.min(s.warmth, warmthEnd) * 0.3 + warmthEnd * 0.7;
      if (warmthEnd < 35) s.damage((35 - warmthEnd) * 0.8, 'a long cold wait (simulated)');
      s.energy = Math.max(5, s.energy - hours * 4);
      s.hydration = Math.max(5, s.hydration - hours * 5);
      s.stamina = 100;
      this.passTime(hours);
      g.env.skip(minutes);
      g.bus.emit('player:rested', { minutes, where: 'cabin' });
      g.screens.setFade(0, 1.5);
      g.resumeFromModal();
      if (fuelShare < 0.99) g.hud.notify('The stove burned out while you waited', 'alert', 5000);
      this.thought('Hours of waiting. Then, faintly, rotors.', 4000);
    }, 1100);
  }

  /** Finish story beats that were mid-way when time skips (their timers are cancelled). */
  flushStory() {
    if (this.flags.broadcastStarted && !this.completed.has('broadcast')) {
      this.station.setPower(false);
      this.complete('broadcast');
    }
    if (this.flags.contactTried && !this.completed.has('contact')) {
      this.complete('contact');
      if (this.chapter < 3) this.setChapter(3);
    }
  }

  /** Sleep through to first light; the outcome depends on how the shelter was prepared. */
  private overnight(where: 'cabin' | 'hut', campStoveOn: boolean) {
    const g = this.g;
    const env = g.env;
    const inv = g.inventory;
    const s = g.survival;
    const hours = this.hoursUntilMorning();
    const minutes = Math.round(hours * 60);
    // Carry-in firewood is loaded before sleeping (the dialog tells you to; be generous).
    if (where === 'cabin' && this.stoveLit) while (inv.has('firewood')) {
      inv.remove('firewood', 1, 'used');
      this.stoveFuel += LOAD_HOURS;
    }
    const fuelHours = where === 'cabin' && this.stoveLit ? this.stoveFuel + this.woodbox * LOAD_HOURS : 0;
    const fuelShare = hours > 0 ? Math.min(1, fuelHours / hours) : 1;
    const dry = s.wetness < 30;
    const fed = s.energy >= 55;
    const watered = s.hydration >= 55 || inv.water.liters >= 0.5;
    const blanket = inv.has('blanket');
    // Radio lines and thoughts queued before sleeping belong to yesterday.
    this.cancelMessages();
    this.flushStory();
    g.audio.setStatic(0);
    g.screens.setFade(1, 1.2);
    window.setTimeout(() => {
      if (campStoveOn) {
        const rec = g.decisions.record('carbon-monoxide', 'slept-indoors');
        g.decisions.link(rec.id, 'Carbon monoxide built up in the closed cabin overnight (simulated). You did not wake up.', 'delayed');
        this.flags.coRecorded = true;
        this.ending = true;
        env.skip(Math.min(minutes, 240));
        s.damage(100, 'carbon monoxide poisoning (simulated)');
        g.endMission('failed', 'Carbon monoxide from the camp stove built up in the closed cabin while you slept (simulated). The CDC warns that people who are sleeping can die from carbon monoxide poisoning before they have any symptoms.');
        return;
      }
      if (blanket) inv.remove('blanket', 1, 'used');
      if (watered && inv.water.liters >= 0.5) inv.water.liters -= 0.5;
      const ins = inv.insulation();
      const warmthEnd = Math.max(5, Math.min(92, 25 + 60 * fuelShare + (blanket ? 12 : 0) + (dry ? 6 : -12) + ins * 15));
      s.warmth = warmthEnd;
      if (warmthEnd < 35) s.damage((35 - warmthEnd) * 2, 'a freezing night (simulated)');
      if (!fed) s.damage(8, 'a night without food in the cold (simulated)');
      s.energy = Math.max(5, Math.min(100, s.energy + (fed ? 8 : -30) + (warmthEnd > 60 ? 6 : -12)));
      s.hydration = Math.max(5, Math.min(100, s.hydration - 30 + (watered ? 30 : 0)));
      s.wetness = fuelShare >= 0.5 ? 0 : Math.max(0, s.wetness - 20);
      s.stamina = 100;
      s.frost = 0;
      s.co = 0;
      this.passTime(hours);
      this.cabinHeat = this.stoveLit ? 1 : 0.2;
      env.skip(minutes);
      this.flags.slept = true;
      this.nextWake += 24 * 60;
      const heldNight = this.heldOver;
      this.heldOver = false;
      // The crew takes off in the morning twilight, about 20 minutes after you wake.
      if (heldNight) this.launchAt = env.time + 20;
      this.complete('night');
      if (!this.flags.nightDecided) {
        this.flags.nightDecided = true;
        g.decisions.record('stay-or-go', 'waited');
      }
      if (!this.flags.weatherDecided) {
        this.flags.weatherDecided = true;
        g.decisions.record('weather-response', 'sheltered');
      }
      const rec = g.decisions.record('overnight-prep', 'rested', { fuelShare, dry, fed, watered, blanket, where });
      const notes: string[] = [];
      if (fuelShare < 0.99) notes.push(where === 'hut' ? 'No stove in the hut: the night was bitterly cold.' : `The stove burned out around ${Math.round(fuelShare * 100)}% of the way through the night.`);
      notes.push(`Woke at ${env.clock()} with body heat ${Math.round(warmthEnd)}.`);
      g.decisions.link(rec.id, notes.join(' '), 'delayed');
      g.bus.emit('player:rested', { minutes, where });
      if (this.chapter < 2) this.setChapter(2);
      else this.refreshObjective();
      g.requestCheckpoint('Morning');
      g.screens.setFade(0, 2.0);
      g.resumeFromModal();
      if (heldNight) this.say('You', warmthEnd > 60 ? 'Morning. Clear and still. They can fly today.' : 'I made it through. Barely. The sky is clear: they can fly.', 4500, 'thought', 1.5);
      else if (this.awaitingWelfare()) {
        const left = this.nightsUntilFlight();
        this.say('You', left > 0 ? `Day ${Math.floor(env.time / 1440) + 1}. ${left} more night${left === 1 ? '' : 's'} before the flight. ${warmthEnd > 60 ? 'Wood and food first.' : 'I cannot take many more nights like that.'}` : 'Day four. They are coming today. Get to the landing clearing.', 5000, 'thought', 1.5);
      } else this.say('You', warmthEnd > 60 ? 'The wind has dropped. The storm has passed.' : 'I barely slept. So cold. The storm has passed, at least.', 4500, 'thought', 1.5);
    }, 1300);
  }

  private refillDialog() {
    const g = this.g;
    const inv = g.inventory;
    g.pauseForModal();
    const refill = (treat: boolean) => {
      inv.water.liters = 1;
      inv.water.treated = treat;
      this.warmWater = 0;
      this.refilledOnce = true;
      if (treat) inv.remove('tablets', 1, 'used');
      g.audio.splash(false);
      g.hud.notify(treat ? 'Bottle filled and treated' : 'Bottle filled with untreated river water');
      g.resumeFromModal();
    };
    g.modals.dialog('Refill water bottle', ['The open water at the bank is clear and painfully cold.'], [['Tablets', String(inv.count('tablets'))]], [
      { label: 'Fill and treat (1 tablet)', primary: true, disabled: !inv.has('tablets'), action: () => refill(true) },
      { label: 'Fill without treating', action: () => refill(false) },
      { label: 'Cancel', action: () => g.resumeFromModal() },
    ]);
  }

  /* -------------------------------------------------------- Using items */
  /** Inventory "use" handler. Returns a message to show, or null. */
  /**
   * Game minutes for fine work with the hands (matches, small parts): half as
   * long again in mittens, which trade dexterity for warmth.
   */
  fineWork(minutes: number): number {
    if (this.g.inventory.handwear() !== 'mittens') return minutes;
    if (!this.flags.mittenWorkTold) {
      this.flags.mittenWorkTold = true;
      this.thought('Clumsy in these mittens. It takes longer, but my fingers stay warm.', 4000);
    }
    return Math.round(minutes * 1.5);
  }

  useItem(id: string): string | null {
    const g = this.g;
    const inv = g.inventory;
    const s = g.survival;
    switch (id) {
      case 'wear-gloves':
      case 'wear-mittens': {
        const which = id === 'wear-gloves' ? 'gloves' : 'mittens';
        if (!inv.wearHands(which)) return null;
        return which === 'mittens' ? 'You pull the mittens on over cold fingers. Warmer, but fine work will be slower.' : 'You pull the gloves back on. Your fingers are free for fine work.';
      }
      case 'flashlight':
        this.toggleFlashlight();
        return null;
      case 'battery':
        if (!inv.has('flashlight')) return 'No flashlight to put them in.';
        inv.remove('battery', 1, 'used');
        inv.flashlightCharge = 100;
        return 'Flashlight batteries replaced (100%).';
      case 'water': {
        if (inv.water.liters <= 0.01) return 'The bottle is empty. Melt snow on a stove, or refill at the river.';
        g.hands?.play('drink');
        inv.water.liters = Math.max(0, inv.water.liters - 0.25);
        s.hydration = Math.min(100, s.hydration + 30);
        let warmMsg = '';
        if (this.warmWater > 0) {
          this.warmWater = Math.max(0, this.warmWater - 0.25);
          s.warmth = Math.min(100, s.warmth + 4);
          warmMsg = ' Still warm from the stove.';
        }
        g.bus.emit('water:drank', { source: 'bottle', treated: inv.water.treated });
        if (!inv.water.treated) {
          if (!this.flags.untreatedDrinkRecorded) {
            this.flags.untreatedDrinkRecorded = true;
            const rec = g.decisions.record('water-source', 'untreated');
            s.schedule(70, () => {
              s.energy = Math.max(0, s.energy - 22);
              g.hud.notify('Stomach cramps (simulated): energy reduced');
              g.decisions.link(rec.id, 'Stomach cramps (simulated illness risk): energy dropped by 22.', 'delayed');
            });
          }
        } else if (this.refilledOnce && !this.flags.firstWaterRecorded) {
          this.flags.firstWaterRecorded = true;
          g.decisions.record('water-source', 'treated');
        }
        return `You drink.${warmMsg} ${inv.water.liters.toFixed(2)} L left.`;
      }
      case 'eat-snow': {
        if (g.sheltered) return 'There is no clean snow in here.';
        s.hydration = Math.min(100, s.hydration + 10);
        s.warmth = Math.max(0, s.warmth - 7);
        if (!this.flags.ateSnowRecorded) {
          this.flags.ateSnowRecorded = true;
          const rec = g.decisions.record('water-from-snow', 'ate-snow');
          g.decisions.link(rec.id, 'Body heat dropped by 7 as the snow melted inside you (simulated).', 'immediate');
        }
        return 'You eat a handful of snow. It barely helps your thirst, and the cold goes straight through you.';
      }
      case 'treat-water':
        if (!inv.has('tablets')) return null;
        inv.remove('tablets', 1, 'used');
        inv.water.treated = true;
        return 'Water treated.';
      case 'food':
        g.hands?.play('eat');
        inv.remove('food', 1, 'consumed');
        s.energy = Math.min(100, s.energy + 30);
        return 'You eat a ration bar. Food is fuel: your body turns it into heat.';
      case 'firstaid':
        if (s.health > 92) return 'No injuries need treating right now.';
        inv.remove('firstaid', 1, 'used');
        s.health = Math.min(100, s.health + 45);
        return 'Injuries cleaned and dressed.';
      case 'blanket':
        inv.blanketActive = 150;
        inv.remove('blanket', 1, 'used');
        if (this.coldTimer >= 0) this.recordCold('warmed', 'the emergency blanket');
        return 'You wrap the emergency blanket around you. It will reduce heat loss for a while.';
      case 'dry-layers': {
        if (s.wetness < 25) return 'You are dry enough. Save them for when you get wet.';
        const was = s.wetness;
        s.wetness = 4;
        inv.remove('dry-layers', 1, 'used');
        if (this.wetTimer >= 0 || was > 45) this.recordWet('changed', was);
        return g.sheltered ? 'You strip off the wet layers and pull on dry wool. Instantly warmer.' : 'You change into dry layers as fast as you can in the wind. Much better.';
      }
      case 'handwarmer':
        inv.remove('handwarmer', 1, 'used');
        inv.handwarmerActive = 150;
        if (this.frostTimer >= 0) this.recordFrost('warmed', 'hand warmers');
        return `You shake the warmers and push them into your ${inv.handwear() === 'bare' ? 'pockets, then your hands after them' : inv.handwear()}. Feeling creeps back into your fingers.`;
      case 'campstove':
        return this.useCampStove();
      case 'firekit':
        return this.bush.buildFire();
      case 'cooked-meat':
        g.hands?.play('eat');
        inv.remove('cooked-meat', 1, 'consumed');
        s.energy = Math.min(100, s.energy + 50);
        s.warmth = Math.min(100, s.warmth + 4);
        return 'You eat the roast meat, hot and cooked through. Your body will turn it into heat for hours.';
      case 'meat':
        return 'Never eat game raw. Cook it all the way through first, over a fire or on the stove.';
      case 'rifle': {
        const msg = this.hunt.toggle();
        return msg;
      }
      case 'cooked-hare':
        g.hands?.play('eat');
        inv.remove('cooked-hare', 1, 'consumed');
        s.energy = Math.min(100, s.energy + 45);
        s.warmth = Math.min(100, s.warmth + 3);
        return 'You eat the hot hare meat. A real meal: your body will turn it into heat.';
      case 'flare':
        if (this.heli !== 'circling' || !this.atZone()) return 'Save it until the helicopter is overhead and can see you.';
        inv.remove('flare', 1, 'used');
        this.signal('flare');
        return 'The flare hisses to life, bright red against the snow.';
    }
    return null;
  }

  private useCampStove(): string | null {
    const g = this.g;
    const inv = g.inventory;
    if (!inv.has('water')) return 'You have no bottle to fill.';
    if (inv.water.liters >= 0.95) return 'Your bottle is already full.';
    if (this.campStoveT > 0) return 'The camp stove is already burning.';
    if (g.sheltered) {
      const where = g.shelterName;
      g.modals.close();
      g.pauseForModal();
      const opts = [
        {
          label: 'Light it here, inside',
          action: () => {
            this.campStoveT = 75;
            this.campStoveWhere = where;
            if (!this.flags.coRecorded) {
              this.flags.coRecorded = true;
              g.decisions.record('carbon-monoxide', 'indoors');
            }
            g.resumeFromModal();
            g.hud.notify('The camp stove is burning indoors. Snow is melting in the pot.');
            this.messageTimers.push(window.setTimeout(() => this.finishCampMelt(), 60000 / 1));
          },
        },
        { label: 'Take it outside first', primary: true, action: () => g.resumeFromModal() },
      ];
      if (where === 'cabin' && this.stoveLit) opts.splice(1, 0, { label: 'Use the wood stove instead', action: () => { g.resumeFromModal(); this.meltOnWoodStove(); } });
      g.modals.dialog('Camp stove', ['You are indoors. The camp stove has no chimney, so its exhaust stays in the room.'], [['Label', 'FOR OUTDOOR USE ONLY']], opts);
      return null;
    }
    // Outdoors: safe, but you stand still in the cold while it works.
    g.modals.close();
    g.pauseForModal();
    g.screens.setFade(1, 0.5);
    window.setTimeout(() => {
      const ex = g.env.exposure();
      const s = g.survival;
      const ins = Survival.effectiveInsulation(inv.insulation(), s.wetness, inv.blanketActive > 0);
      s.warmth = Math.max(5, s.warmth - (2 + 10 * Survival.coldStress(ex.windChillC) * (1 - ins)));
      g.env.skip(15);
      inv.water.liters = 1;
      inv.water.treated = true;
      this.warmWater = 1;
      if (!this.flags.coRecorded) {
        this.flags.coRecorded = true;
        g.decisions.record('carbon-monoxide', 'outdoors');
      }
      if (!this.flags.meltRecorded) {
        this.flags.meltRecorded = true;
        g.decisions.record('water-from-snow', 'melted', { method: 'camp stove' });
      }
      g.screens.setFade(0, 0.8);
      g.resumeFromModal();
      g.hud.notify(`Melted a liter of snow outside · ${g.env.clock()}`);
    }, 550);
    return null;
  }

  private finishCampMelt() {
    const g = this.g;
    if (this.ending) return;
    g.inventory.water.liters = 1;
    g.inventory.water.treated = true;
    this.warmWater = 1;
    if (!this.flags.meltRecorded) {
      this.flags.meltRecorded = true;
      g.decisions.record('water-from-snow', 'melted', { method: 'camp stove' });
    }
    g.hud.notify('Bottle refilled with melted snow');
  }

  /** Bottle has been refilled from the river at least once. */
  refilledOnce = false;

  toggleFlashlight() {
    const g = this.g;
    if (!g.inventory.has('flashlight')) {
      g.hud.notify('You have no flashlight');
      return;
    }
    if (!g.inventory.toggleFlashlight()) {
      g.hud.notify('Flashlight battery is empty');
      return;
    }
    g.audio.click();
    const now = g.realSeconds;
    this.flashTimes.push(now);
    this.flashTimes = this.flashTimes.filter((t) => now - t < 4);
    if (this.heli === 'circling' && this.atZone() && this.flashTimes.length >= 6 && !this.signalled) this.signal('flashlight');
  }

  /** At the pickup zone (Ridge Meadow, or the landing clearing for the welfare flight). */
  private atZone() {
    const m = landmark(this.heliZone);
    const p = this.g.player.position;
    return Math.hypot(p.x - m.x, p.z - m.z) < m.triggerRadius + 8;
  }

  private openTowerPanel() {
    const g = this.g;
    g.pauseForModal();
    const el = buildTowerPanel(this.tower, {
      hasFuse: () => g.inventory.has('fuse'),
      useFuse: () => {
        g.inventory.remove('fuse', 1, 'used');
      },
      hasFuel: () => g.inventory.has('fuel'),
      useFuel: () => {
        g.inventory.remove('fuel', 1, 'used');
        g.audio.splash(false);
      },
      readNotes: () => this.flags.notesRead,
      truth: () => ({ injured: g.survival.health < 70, cold: g.survival.warmth < 50 || g.survival.wetness > 50 || g.survival.frost > 50 }),
      sound: (k, level = 0.5) => {
        if (k === 'static') {
          g.audio.setStatic(level);
          window.setTimeout(() => g.audio.setStatic(0), 700);
        } else if (k === 'pull') g.audio.crackle(0.6);
        else if (k === 'engine') g.hud.notify('Generator running');
        else g.audio.click();
      },
      powered: () => {
        this.complete('power');
        g.bus.emit('tower:powered', {});
        const S = g.world.structures;
        if (S.towerLight) S.towerLight.intensity = 30;
        this.refreshObjective();
      },
      transmit: (m) => this.transmit(m),
      close: () => {
        g.modals.close();
        g.resumeFromModal();
      },
    });
    g.modals.mount('tower', el);
  }

  private transmit(m: { location: string; injured: boolean; cold: boolean; need: string; conditionAccurate: boolean }) {
    const g = this.g;
    this.complete('transmit');
    // A welfare flight already in the air is sent to the meadow instead.
    const airborne = this.heli !== 'none' && this.heli !== 'grounded';
    this.setZone('meadow');
    g.bus.emit('tower:transmitted', { message: { location: m.location, need: m.need } });
    const rec = g.decisions.record('distress-message', 'sent', { location: m.location, conditionAccurate: m.conditionAccurate, need: m.need });
    let eta = 75;
    if (m.location !== 'tower') eta += 45;
    if (m.need !== 'evac') eta += 30;
    this.heliETA = eta;
    this.heliT = 0;
    if (eta > 75) g.decisions.link(rec.id, `Dispatch needed extra time to confirm your position and request: helicopter ETA +${eta - 75} s.`, 'immediate');
    this.say('Dispatch', 'Relay Three, Dispatch. We copy you. Stand by...', 4500, 'radio', 1.5);
    if (airborne) {
      this.heli = 'inbound';
      this.heliETA = 40;
      this.heliT = this.heliETA * 0.55;
      this.say('Pilot', 'Copy, Dispatch. Turning for Ridge Meadow now.', 4500, 'radio', 6.5);
    } else {
      // A second front is closing the pass: nobody flies until first light tomorrow.
      // The night has to be survived again (the hut has no heat; the cabin is a long walk back).
      this.heli = 'grounded';
      this.heldOver = true;
      if (g.env.time >= this.nextWake - 30) this.nextWake += 24 * 60;
      this.say('Dispatch', 'We copy your position and your condition. But a second front is closing the pass, and nothing can fly through it. The crew launches at first light tomorrow.', 8000, 'radio', 6.5);
      this.say('Dispatch', 'Get into shelter, keep warm and eat what you have. Be at Ridge Meadow in the morning, with a flare. Dispatch out.', 7000, 'radio', 15.5);
      g.decisions.link(rec.id, 'Weather over the pass held the helicopter until the next morning: you had to get through a second night.', 'immediate');
    }
    this.setChapter(4);
    g.bus.emit('heli:inbound', {});
  }

  private launchHeli(located = true) {
    this.heli = 'inbound';
    this.heliT = 0;
    const where = located ? 'Rescue is launching: the same crew that dropped you off. Your landing zone is Ridge Meadow, about 160 meters south along the ridge trail.' : 'We could not confirm your position. Use Ridge Meadow on the east ridge if you can reach it. We will search there first.';
    this.say('Dispatch', where, 7000, 'radio', 6.5);
    this.say('Dispatch', 'Wait at the edge of the meadow, out of the wind. When you hear rotors, light your flare. Stay clear until the aircraft is down. Dispatch out.', 7000, 'radio', 14);
    this.refreshObjective();
  }

  private setZone(z: 'meadow' | 'lz') {
    if (this.heliZone === z) return;
    this.heliZone = z;
    this.inboundSafe = null;
    this.orbitY = null;
  }

  /** Sheltered route: the welfare flight comes to the landing clearing. */
  private launchWelfareFlight() {
    this.setZone('lz');
    if (!this.g.decisions.has('way-out')) this.g.decisions.record('way-out', 'stayed');
    this.heli = 'inbound';
    this.heliETA = 50;
    this.heliT = 0;
    this.setChapter(4);
    this.g.bus.emit('heli:inbound', {});
    this.say('Pilot', 'Caribou Fork, it is your pilot from the drop. Dispatch sent us to check on you. Heading for your landing clearing.', 7000, 'radio', 1);
  }

  private signal(method: 'flare' | 'flashlight') {
    if (this.signalled) return;
    this.signalled = true;
    const g = this.g;
    g.decisions.record('signal-method', method);
    g.bus.emit('signal:used', { method });
    if (method === 'flare') g.startFlare(g.player.position.clone());
    this.say('Pilot', 'Got you. We are coming down. Stay clear of the rotor until we are on the ground.', 6000, 'radio', 1);
    if (this.heliZone === 'lz' && !this.completed.has('lzReturn')) this.complete('lzReturn');
    this.heli = 'landing';
    this.heliT = 0;
    this.refreshObjective();
  }

  private board() {
    if (this.ending) return;
    this.ending = true;
    this.complete('board');
    const clock = this.g.env.clock();
    if (this.heliZone === 'lz') this.g.endMission('sheltered', `You waited out the blizzard, got the station's power back, heard Dispatch and stayed put. The crew that dropped you off picked you up from the landing clearing at ${clock}.`);
    else this.g.endMission('rescued', `You waited out the blizzard, repaired the relay, called for help and were picked up from Ridge Meadow at ${clock} by the crew that dropped you off.`);
  }

  /* -------------------------------------------------------- Per-frame logic */
  update(dt: number) {
    const g = this.g;
    if (this.ending) return;
    const p = g.player.position;
    const env = g.env;
    const inv = g.inventory;
    const s = g.survival;

    // Stove: burns fuel on the game clock; the cabin warms up while it burns.
    if (this.stoveLit) this.burnFuel((dt * GAME_MINUTES_PER_SECOND) / 60);
    this.cabinHeat = Math.max(0, Math.min(1, this.cabinHeat + dt * (this.stoveLit ? 0.04 : -0.01)));
    if (this.fireLight) this.fireLight.intensity = this.stoveLit ? 5 + Math.sin(g.realSeconds * 13) * 0.8 + Math.random() * 1.2 : 0;
    if (this.campStoveT > 0) this.campStoveT = Math.max(0, this.campStoveT - dt);
    this.bush.update(dt);
    this.wild.update(dt);
    this.station.update(dt);
    // The checklist follows body state and fuel, so keep it current.
    this.objTimer -= dt;
    if (this.objTimer <= 0) {
      this.objTimer = 1;
      this.refreshObjective();
    }
    // Chapter 3 begins with the morning, even without sleeping.
    if (this.chapter === 1 && this.completed.has('broadcast') && env.time >= WAKE_TIME && env.lightLevel() !== 'dark') this.setChapter(2);
    // The welfare flight Dispatch promised (only if no distress call changed the plan).
    if (this.flightAt !== null && this.heli === 'none' && !this.tower.transmitted && env.time >= this.flightAt && !env.grounded()) this.launchWelfareFlight();

    // Carbon monoxide symptoms (simulated)
    if (s.co > 35 && !this.flags.co35) {
      this.flags.co35 = true;
      g.hud.notify('Headache and dizziness (simulated carbon monoxide exposure)', 'alert', 6000);
      this.thought('My head is pounding. I feel sick and dizzy.', 4000);
    }
    if (s.co > 65 && !this.flags.co65) {
      this.flags.co65 = true;
      this.thought('I need fresh air. Now.', 3500);
      const rec = g.decisions.last('carbon-monoxide');
      g.decisions.link(rec?.id, 'Carbon monoxide built up enough to cause dizziness and confusion (simulated).', 'immediate');
    }

    // Landmark enter/exit
    for (const l of LANDMARKS) {
      const d = Math.hypot(p.x - l.x, p.z - l.z);
      const inside = d < l.triggerRadius;
      if (inside && !this.inside.has(l.id)) {
        this.inside.add(l.id);
        g.bus.emit('landmark:entered', { id: l.id });
        this.onEnter(l.id);
      } else if (!inside && d > l.triggerRadius + 6 && this.inside.has(l.id)) {
        this.inside.delete(l.id);
        g.bus.emit('landmark:exited', { id: l.id });
        this.onExit(l.id);
      }
    }

    // Storm arrival
    const blizzard = env.w.snow > 0.8 && env.w.wind > 1.0;
    const cabin = landmark('cabin');
    const dCabin = Math.hypot(p.x - cabin.x, p.z - cabin.z);
    if (blizzard && !this.flags.stormArrived) {
      this.flags.stormArrived = true;
      const ex = env.exposure();
      g.hud.notify(`Blizzard: visibility under a quarter mile · wind chill ${Math.round(ex.windChillC)} °C`, 'alert', 7000);
      if (this.flags.cabinVisited) {
        if (!this.flags.broadcastStarted) this.startBroadcast();
        if (dCabin < cabin.triggerRadius + 4) {
          this.flags.weatherDecided = true;
          g.decisions.record('weather-response', 'sheltered');
        } else this.flags.stormPending = true;
      } else this.flags.stormPending = true;
    }
    if (this.flags.stormPending && !this.flags.weatherDecided && blizzard) {
      if (dCabin < cabin.triggerRadius) {
        this.flags.weatherDecided = true;
        this.flags.stormPending = false;
        g.decisions.record('weather-response', 'sheltered');
      } else if (this.flags.cabinVisited && dCabin > cabin.triggerRadius + 14) {
        this.flags.weatherDecided = true;
        this.flags.stormPending = false;
        const rec = g.decisions.record('weather-response', 'continued');
        g.decisions.causes.set('cold', rec.id);
      }
    } else if (this.flags.stormArrived && !this.flags.weatherDecided && blizzard && this.flags.cabinVisited && dCabin > cabin.triggerRadius + 14) {
      this.flags.weatherDecided = true;
      const rec = g.decisions.record('weather-response', 'continued');
      g.decisions.causes.set('cold', rec.id);
    }
    // Moving at night through the blizzard instead of sheltering
    if (!this.flags.slept && !this.flags.nightDecided && this.flags.cabinVisited && (blizzard || env.lightLevel() === 'dark') && env.time < WAKE_TIME - 60) {
      const hut = landmark('tower');
      const atHut = Math.hypot(p.x - hut.x, p.z - hut.z) < hut.triggerRadius;
      if (dCabin > cabin.triggerRadius + 30 && !atHut) {
        this.flags.nightDecided = true;
        const rec = g.decisions.record('stay-or-go', 'travelled');
        g.decisions.causes.set('cold', rec.id);
      }
    }

    // River current and water state
    const depth = g.player.waterDepth;
    if (depth > 0.05) {
      const k = Math.min(1.6, 0.25 + depth * 0.9);
      const fx = riverDX(p.z);
      const n = Math.hypot(fx, 1);
      g.player.current.set((fx / n) * k, (1 / n) * k);
    } else g.player.current.set(0, 0);
    const nearFord = Math.abs(p.z - FORD_Z) < 16;
    if (depth > 0.95 && !this.flags.deepRecorded && !nearFord && g.realSeconds - this.lastCollapseAt > 12) {
      this.flags.deepRecorded = true;
      const rec = g.decisions.record('cold-water', 'entered');
      g.decisions.causes.set('wet', rec.id);
      g.audio.splash(true);
    }
    const sd = riverSignedDistance(p.x, p.z);
    if (Math.abs(sd) > riverHalfWidth(p.z) + 1) {
      const side = sd > 0 ? 'east' : 'west';
      if (side === 'east' && this.crossedSide === 'west') {
        this.complete('river');
        this.flags.bridgeCrossed = this.flags.bridgeCrossed || Math.abs(p.z - BRIDGE_Z) < 20;
        if (Math.abs(p.z - FORD_Z) < 25) {
          const route = g.decisions.last('route-choice');
          g.decisions.link(route?.id, `Waded the ford: boots and legs soaked (wetness ${Math.round(s.wetness)}) at ${Math.round(env.airTemperature())} °C.`, 'immediate');
          if (route) g.decisions.causes.set('wet', route.id);
          if (this.flags.bridgeInspected && !g.decisions.has('bridge-crossing')) g.decisions.record('bridge-crossing', 'avoided');
        }
        this.refreshObjective();
      }
      this.crossedSide = side;
    }

    // Bridge weak span
    const B = g.world.structures.bridgeInfo;
    if (!this.flags.bridgeCollapsed && g.player.platformTag && g.player.platformTag.startsWith('bridge')) {
      const rel = new THREE.Vector3(p.x - B.weakCenter.x, 0, p.z - B.weakCenter.z);
      const along = rel.dot(B.axis);
      if (Math.abs(along) < B.weakHalf) {
        if (this.flags.bridgeRigged) {
          if (!g.decisions.has('bridge-crossing')) {
            g.decisions.record('bridge-crossing', 'secured');
            this.thought('Holding the line, one step at a time along the beam.', 3500);
          }
        } else this.collapseBridge();
      }
    }

    // Off-route detection (S.T.O.P.)
    const td = trailDistance(p.x, p.z).d;
    const atLandmark = LANDMARKS.some((l) => Math.hypot(p.x - l.x, p.z - l.z) < l.triggerRadius + 10);
    this.lastTrailDistance = td;
    if (td > 32 && !atLandmark && this.offRecords < 2) {
      this.offTimer += dt;
      if (this.offTimer > 75 && !this.offEpisodeRecorded) {
        this.offEpisodeRecorded = true;
        this.offRecords++;
        g.decisions.record('off-route', 'wandered', { distance: td });
      }
    } else if (td < 12) {
      this.offTimer = 0;
      this.offEpisodeRecorded = false;
    }

    // Cold response
    if (s.warmth < 30 && this.coldTimer < 0 && this.coldRecords < 2) {
      this.coldTimer = 0;
      this.thought(s.wetness > 50 ? "I'm soaked and shaking. I have to get warm." : "I'm shivering hard. My hands are clumsy.", 4000);
    }
    if (this.coldTimer >= 0) {
      this.coldTimer += dt;
      if (g.nearStove && this.coldTimer > 1) this.recordCold('warmed', 'the stove');
      else if (g.sheltered && this.coldTimer > 1 && g.shelterName === 'cabin' && this.stoveLit) this.recordCold('warmed', 'the heated cabin');
      else if (g.sheltered && this.coldTimer > 1) this.recordCold('warmed', 'shelter');
      else if (this.coldTimer > 70 && s.warmth < 30) this.recordCold('ignored');
      else if (s.warmth > 45) this.coldTimer = -1;
    }

    // Wet clothing
    if (s.wetness > 55 && this.wetTimer < 0 && this.wetRecords < 2) {
      this.wetTimer = 0;
      this.thought("My clothes are wet through. They won't keep me warm like this.", 4000);
    }
    if (this.wetTimer >= 0) {
      this.wetTimer += dt;
      if (s.wetness < 20) this.recordWet(g.nearStove ? 'dried' : 'changed', 60);
      else if (this.wetTimer > 90 && !g.nearStove && s.wetness > 55) this.recordWet('stayed-wet', s.wetness);
    }

    // Frostbite risk
    if (s.frost > 55 && this.frostTimer < 0 && this.frostRecords < 2) {
      this.frostTimer = 0;
      const hw = inv.handwear();
      this.thought(hw === 'mittens' ? 'My face is going numb in this wind.' : hw === 'gloves' ? 'My fingers are going numb, even in the gloves.' : 'My fingers are white and numb. I can barely feel them.', 4500);
    }
    if (this.frostTimer >= 0) {
      this.frostTimer += dt;
      if (s.frost < 25) this.recordFrost('warmed', g.sheltered ? 'shelter' : inv.handwarmerActive > 0 ? 'hand warmers' : 'getting out of the wind');
      else if (s.frost >= 100 || this.frostTimer > 90) this.recordFrost('ignored');
    }

    // Overexertion in deep snow
    if (!this.flags.exertRecorded && g.deepSnow && s.exhausted) {
      this.flags.exertRecorded = true;
      g.decisions.record('overexertion', 'exhausted');
    }

    // Darkness preparation
    if (!this.flags.darkRecorded && env.lightLevel() !== 'day' && env.time < WAKE_TIME - 120) {
      this.flags.darkRecorded = true;
      const choice = inv.has('flashlight') ? (inv.has('battery') || inv.flashlightCharge > 70 ? 'prepared' : 'light-only') : 'no-light';
      g.decisions.record('darkness-prep', choice, { charge: inv.flashlightCharge });
      this.thought(`Getting dark already, and it is only ${env.clock()}.`, 3500);
      if (this.flags.cabinVisited && !this.flags.broadcastStarted) this.startBroadcast();
    }

    // River refill interactable follows the player near water
    const refill = g.interactions.list.find((i) => i.id === 'river-refill');
    if (refill) {
      const f = g.player.forward(new THREE.Vector3());
      f.y = 0;
      f.normalize();
      const probe = p.clone().addScaledVector(f, 1.6);
      const wl = g.world.waterLevel(probe.x, probe.z);
      const gnd = g.world.hf.height(probe.x, probe.z);
      if (wl !== null && wl > gnd + 0.05 && g.player.waterDepth < 0.6) refill.position.set(probe.x, wl, probe.z);
      else refill.position.set(0, -999, 0);
    }

    // Helicopter sequence
    if (this.heli === 'grounded' && !this.heldOver && !env.grounded() && (this.launchAt !== null ? env.time >= this.launchAt : env.lightLevel() === 'day')) {
      this.launchAt = null;
      this.say('Dispatch', 'Relay Three, Dispatch. The weather has cleared and the aircraft is airborne.', 5000, 'radio', 0.5);
      this.launchHeli(true);
    }
    this.updateHeli(dt);

    // Failure
    if (s.health <= 0 && !this.ending) {
      this.ending = true;
      const cause = s.lastDamageCause || 'your injuries';
      const from = g.decisions.causes.get('cold') ?? g.decisions.causes.get('wet');
      g.decisions.link(from, `Contributed to the expedition ending: ${cause}.`, 'delayed');
      g.endMission('failed', `Your condition gave out (${cause}) at ${env.clock()}. Last position: ${g.world.nearestLandmark(p.x, p.z)}.`);
    }
  }

  private recordCold(choice: 'warmed' | 'ignored', method?: string) {
    if (this.coldTimer < 0) return;
    this.coldTimer = -1;
    this.coldRecords++;
    this.g.decisions.record('cold-response', choice, { method });
    const wetFrom = this.g.decisions.causes.get('wet');
    if (wetFrom) this.g.decisions.link(wetFrom, choice === 'warmed' ? 'Getting wet here later made you dangerously cold.' : 'Getting wet here later left you dangerously cold for a long time.', 'delayed');
  }

  private recordWet(choice: 'changed' | 'dried' | 'stayed-wet', wetness: number) {
    if (this.wetRecords >= 2) return;
    this.wetTimer = -1;
    this.wetRecords++;
    this.g.decisions.record('wet-response', choice, { wetness });
  }

  private recordFrost(choice: 'warmed' | 'ignored', method?: string) {
    if (this.frostTimer < 0) return;
    this.frostTimer = -1;
    this.frostRecords++;
    const rec = this.g.decisions.record('frostbite-response', choice, { method });
    if (choice === 'ignored') this.g.decisions.link(rec.id, 'Skin on your hands and face froze (simulated frostbite damage).', 'immediate');
  }

  private collapseBridge() {
    const g = this.g;
    this.flags.bridgeCollapsed = true;
    this.lastCollapseAt = g.realSeconds;
    g.world.structures.collapseBridge();
    g.audio.crash();
    window.setTimeout(() => g.audio.splash(true), 700);
    const rec = g.decisions.record('bridge-crossing', this.flags.bridgeInspected ? 'unsecured-warned' : 'unsecured');
    g.decisions.causes.set('wet', rec.id);
    g.survival.damage(18, 'injuries from the bridge collapse');
    g.survival.wetness = 100;
    g.bus.emit('bridge:collapsed', {});
    g.bus.emit('player:damaged', { amount: 18, cause: 'bridge collapse' });
    g.flashDamage();
    g.decisions.link(rec.id, 'Fell about 2 m into freezing water: injured (−18 health) and soaked through.', 'immediate');
    this.messageTimers.push(window.setTimeout(() => this.thought('Get out of the water. Now. Then get dry.', 3000), 1500));
  }

  private onEnter(id: string) {
    const g = this.g;
    this.discover(id);
    switch (id) {
      case 'cabin':
        this.flags.cabinVisited = true;
        this.complete('cabin');
        g.env.triggerStorm();
        if (this.chapter === 0 && !this.flags.broadcastStarted) {
          this.say('You', 'The cabin. Get the stove going, then check in on the radio.', 3500, 'thought', 0.5);
          // The radio comes alive on its own if the stove is not lit first.
          this.messageTimers.push(window.setTimeout(() => this.startBroadcast(), 40000));
        }
        if (this.flags.stormArrived || g.env.lightLevel() !== 'day') this.startBroadcast();
        this.refreshObjective();
        break;
      case 'lz':
        if (this.heliZone === 'lz' && this.chapter >= 4 && !this.completed.has('lzReturn')) {
          this.complete('lzReturn');
          this.refreshObjective();
        }
        break;
      case 'bridge':
      case 'ford':
        if (!this.flags.routeChosen && this.crossedSide === 'west') {
          this.flags.routeChosen = true;
          g.decisions.record('route-choice', id);
        }
        if (id === 'bridge' && !this.flags.bridgeInspected) this.thought('The footbridge. The middle span sags under the snow.', 3500);
        break;
      case 'tower':
        this.complete('tower');
        if (this.chapter < 3) this.setChapter(3);
        this.say('You', 'Relay Tower 3. The equipment hut should have the control panel.', 4000, 'thought', 0.5);
        this.refreshObjective();
        break;
      case 'meadow':
        if (this.chapter >= 4 && this.heli !== 'grounded' && this.heliZone === 'meadow') {
          this.complete('meadow');
          this.refreshObjective();
        }
        break;
    }
  }

  private onExit(id: string) {
    const g = this.g;
    if (id === 'lz' && !this.flags.leftLz) {
      this.flags.leftLz = true;
      const inv = g.inventory;
      const kit = ['parka', 'hat', 'gloves', 'flashlight'];
      const missing = kit.filter((k) => !inv.has(k) && !(k === 'gloves' && inv.has('mittens'))).map((k) => ITEMS[k].name.toLowerCase());
      const n = kit.length - missing.length;
      g.decisions.record('gear-check', n === kit.length ? 'full' : n === 0 && !inv.has('compass') ? 'none' : 'partial', { missing });
    }
  }

  private updateHeli(dt: number) {
    const g = this.g;
    if (this.heli === 'none' || this.heli === 'grounded') return;
    this.heliT += dt;
    const m = landmark(this.heliZone);
    const gy = g.world.hf.height(m.x, m.z);
    const H = g.heli;
    if (this.heli === 'inbound') {
      const k = this.heliT / this.heliETA;
      if (k >= 1) {
        this.heli = 'circling';
        this.heliT = 0;
        this.signalWait = 0;
        g.bus.emit('heli:arrived', {});
        this.say('Pilot', this.heliZone === 'lz' ? 'Ground party, we are over the clearing where we left you. Show us where you are.' : 'Ground party, we are over the meadow. Show us where you are.', 5500, 'radio');
        this.refreshObjective();
      } else if (k > 0.55) {
        const a = (k - 0.55) / 0.45;
        H.root.visible = true;
        H.rotorSpeed = 1;
        const orbitY = this.orbitAltitude();
        const start = new THREE.Vector3(m.x - 600, gy + 160, m.z + 500);
        const end = new THREE.Vector3(m.x + 40, orbitY, m.z);
        if (!this.inboundSafe) {
          const track = Array.from({ length: 101 }, (_, i) => ({ x: start.x + ((end.x - start.x) * i) / 100, z: start.z + ((end.z - start.z) * i) / 100 }));
          this.inboundSafe = g.world.airspace.safeProfile(track, HELI_CLEAR_RADIUS, HELI_CLEAR_MARGIN, 0.5);
        }
        H.root.position.lerpVectors(start, end, a);
        const f = a * 100, i = Math.min(99, Math.floor(f));
        const safeY = this.inboundSafe[i] + (this.inboundSafe[i + 1] - this.inboundSafe[i]) * (f - i);
        H.root.position.y = Math.max(H.root.position.y, safeY);
        H.root.lookAt(end.x + (end.x - start.x), H.root.position.y, end.z + (end.z - start.z));
        H.root.rotateY(Math.PI);
      }
    }
    if (this.heli === 'circling') {
      const ang = this.heliT * 0.22;
      const r = 40;
      H.root.visible = true;
      H.root.position.set(m.x + Math.cos(ang) * r, this.orbitAltitude() + Math.sin(this.heliT * 0.5) * 2, m.z + Math.sin(ang) * r);
      H.root.rotation.set(0, Math.PI - ang, 0.18);
      H.searchlight.intensity = g.env.darkness() > 0.3 ? 400 : 0;
      if (this.atZone()) {
        if (this.heliZone === 'meadow' && !this.completed.has('meadow')) this.complete('meadow');
        if (this.heliZone === 'lz' && !this.completed.has('lzReturn')) this.complete('lzReturn');
        this.signalWait += dt;
        if (this.signalWait > 40 && !this.signalled) {
          this.signalled = true;
          const rec = g.decisions.record('signal-method', 'none');
          g.decisions.link(rec.id, 'The crew spent extra time searching before spotting you.', 'immediate');
          this.say('Pilot', 'There, by the tree line. Got you. Coming down.', 5000, 'radio');
          this.heli = 'landing';
          this.heliT = 0;
          this.refreshObjective();
        }
      }
    }
    if (this.heli === 'landing') {
      const k = Math.min(1, this.heliT / 12);
      const from = H.root.position.clone();
      const off = this.heliZone === 'lz' ? [-4, 4] : [6, -4];
      const tgy = g.world.hf.height(m.x + off[0], m.z + off[1]);
      const target = new THREE.Vector3(m.x + off[0], tgy + 0.1, m.z + off[1]);
      const e = k * k * (3 - 2 * k);
      const above = Math.max(40, this.orbitAltitude() - target.y);
      H.root.position.lerpVectors(from, new THREE.Vector3(target.x, target.y + (1 - e) * above, target.z), Math.min(1, dt * 1.5 + e * 0.05));
      H.root.rotation.z *= 0.97;
      g.windBoost = Math.max(g.windBoost, Math.max(0, 1 - (H.root.position.y - gy) / 40));
      g.emitWash(H.root.position, 30 * dt * 60);
      if (k >= 1 && H.root.position.distanceTo(target) < 1) {
        H.root.position.copy(target);
        this.heli = 'landed';
        const board = g.interactions.list.find((i) => i.id === 'heli-board');
        if (board) board.position.copy(target).add(new THREE.Vector3(0, 1.2, 0));
        g.world.collision.addBox(target.x, target.z, 1.3, 3.4, -H.root.rotation.y, target.y, target.y + 3, 'heli');
        this.refreshObjective();
        this.thought('The door is open. Get in.', 3000);
      }
    }
    if (this.heli === 'landed') g.windBoost = Math.max(g.windBoost, 0.8);
    const d = H.root.position.distanceTo(g.camera.position);
    const level = H.root.visible ? Math.min(1, 60 / (d + 10)) : 0;
    const toHeli = H.root.position.clone().sub(g.camera.position).normalize();
    const right = new THREE.Vector3(Math.cos(g.player.yaw), 0, -Math.sin(g.player.yaw));
    g.audio.setHelicopter(level, toHeli.dot(right), H.rotorSpeed);
  }
}
