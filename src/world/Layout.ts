/**
 * Authored layout for mission-critical locations. Procedural generation adds
 * natural variation around these fixed points, so every seed has a valid,
 * navigable route to completion.
 *
 * Coordinates: meters, Y up, north = -Z, east = +X. Playable area ±200 m.
 */

export const WORLD_HALF = 200; // playable half-extent
export const TERRAIN_HALF = 330; // detailed terrain mesh half-extent

export interface Landmark {
  id: string;
  name: string;
  x: number;
  z: number;
  /** Radius of the flattened / cleared area. */
  clearRadius: number;
  /** Radius used for "entered landmark" detection. */
  triggerRadius: number;
  /** Shown on the printed map. */
  onMap: boolean;
  description: string;
}

export const LANDMARKS: Landmark[] = [
  { id: 'lz', name: 'Landing Clearing', x: -150, z: 150, clearRadius: 24, triggerRadius: 30, onMap: true, description: 'Helicopter drop point.' },
  { id: 'cabin', name: 'Ranger Cabin', x: -72, z: 58, clearRadius: 17, triggerRadius: 16, onMap: true, description: 'Research station cabin with radio and stove.' },
  { id: 'camp', name: 'Abandoned Research Camp', x: -132, z: -72, clearRadius: 13, triggerRadius: 16, onMap: true, description: 'Old field camp. Supplies may remain.' },
  // Set back ~10 m east of the River Trail's bend at (-20, 18), so the trail runs past it in the open.
  { id: 'shed', name: 'Equipment Shed', x: -12, z: 24, clearRadius: 9, triggerRadius: 10, onMap: true, description: 'Storage shed for field equipment.' },
  { id: 'bridge', name: 'Footbridge', x: 0, z: -46, clearRadius: 0, triggerRadius: 14, onMap: true, description: 'Timber footbridge over the river. Reported damaged.' },
  { id: 'ford', name: 'Gravel Bar Ford', x: 0, z: 140, clearRadius: 0, triggerRadius: 16, onMap: true, description: 'Wide, shallow gravel bar.' },
  { id: 'tower', name: 'Relay Tower 3', x: 150, z: -138, clearRadius: 14, triggerRadius: 16, onMap: true, description: 'Emergency communications relay on the east ridge.' },
  { id: 'trailhead', name: 'Winter Trail', x: -194, z: -100, clearRadius: 0, triggerRadius: 10, onMap: true, description: 'Old trail west toward the highway: days away on foot in winter.' },
  { id: 'meadow', name: 'Ridge Meadow', x: 138, z: 22, clearRadius: 24, triggerRadius: 22, onMap: true, description: 'Open meadow on the ridge shoulder. Helicopter-capable clearing.' },
];

export const landmark = (id: string): Landmark => {
  const l = LANDMARKS.find((l) => l.id === id);
  if (!l) throw new Error(`Unknown landmark ${id}`);
  return l;
};

/* ------------------------------------------------------------------ River */

/** River centerline X as a function of Z (flows north → south). */
export function riverX(z: number): number {
  return 40 + 18 * Math.sin(z / 55) + 6 * Math.sin(z / 23 + 1.3);
}

export function riverDX(z: number): number {
  return (18 / 55) * Math.cos(z / 55) + (6 / 23) * Math.cos(z / 23 + 1.3);
}

/** Water surface elevation along the river (gently descending southward). */
export function riverLevel(z: number): number {
  return 3.2 - z * 0.012;
}

export const BRIDGE_Z = -46;
export const FORD_Z = 140;

/** Half-width of the channel (m). Wider and shallower at the ford. */
export function riverHalfWidth(z: number): number {
  const ford = Math.exp(-((z - FORD_Z) ** 2) / (2 * 14 * 14));
  const bridge = Math.exp(-((z - BRIDGE_Z) ** 2) / (2 * 10 * 10));
  return 6.5 + 6 * ford - 1.2 * bridge;
}

/** Maximum depth at the channel center (m). */
export function riverDepth(z: number): number {
  const ford = Math.exp(-((z - FORD_Z) ** 2) / (2 * 12 * 12));
  const bridge = Math.exp(-((z - BRIDGE_Z) ** 2) / (2 * 12 * 12));
  return 1.7 - 1.25 * ford + 0.5 * bridge;
}

/** Signed horizontal distance from river centerline (approx., + = east). */
export function riverSignedDistance(x: number, z: number): number {
  const d = riverX(z);
  const slope = riverDX(z);
  return (x - d) / Math.sqrt(1 + slope * slope);
}

// Fix bridge / ford landmark X to the river.
landmark('bridge').x = riverX(BRIDGE_Z);
landmark('ford').x = riverX(FORD_Z);

/* ----------------------------------------------------------------- Trails */

export interface Trail {
  id: string;
  name: string;
  points: [number, number][];
  width: number;
}

const bx = riverX(BRIDGE_Z);
const fx = riverX(FORD_Z);

/** Bend in the River Trail where the short path to the Equipment Shed branches off. */
const SHED_JUNCTION: [number, number] = [-20, 18];
const shedL = landmark('shed');
/** Shed yaw: its open front faces the junction (local +Z, as Structures' Frame rotates it). */
export const SHED_RY = Math.atan2(SHED_JUNCTION[0] - shedL.x, SHED_JUNCTION[1] - shedL.z);
/** Where the shed path meets the shed: just outside its open front. */
const SHED_DOOR: [number, number] = [shedL.x + 1.8 * Math.sin(SHED_RY), shedL.z + 1.8 * Math.cos(SHED_RY)];

export const TRAILS: Trail[] = [
  {
    id: 'lz-cabin', name: 'Station Trail', width: 2.4,
    points: [[-150, 150], [-136, 133], [-122, 120], [-110, 104], [-98, 92], [-86, 76], [-72, 62]],
  },
  {
    id: 'cabin-bridge', name: 'River Trail', width: 2.2,
    points: [[-72, 58], [-56, 44], [-38, 30], SHED_JUNCTION, [-6, 2], [bx - 24, -24], [bx - 14, -40], [bx - 8, BRIDGE_Z]],
  },
  {
    id: 'shed-spur', name: 'Shed Path', width: 1.4,
    points: [SHED_JUNCTION, SHED_DOOR],
  },
  {
    id: 'bridge-tower', name: 'Ridge Switchbacks', width: 2.0,
    points: [[bx + 8, BRIDGE_Z], [bx + 22, -56], [bx + 42, -66], [92, -80], [104, -96], [94, -110], [112, -122], [132, -130], [150, -138]],
  },
  {
    id: 'cabin-ford', name: 'Lower Trail', width: 2.0,
    points: [[-72, 58], [-60, 80], [-46, 100], [-30, 118], [fx - 26, 132], [fx - 13, FORD_Z]],
  },
  {
    id: 'ford-meadow', name: 'East Bank Trail', width: 2.0,
    points: [[fx + 13, FORD_Z], [fx + 30, 130], [96, 112], [112, 88], [124, 62], [134, 36], [138, 22]],
  },
  {
    id: 'meadow-tower', name: 'Ridge Trail', width: 2.0,
    points: [[138, 22], [144, 0], [150, -26], [154, -56], [158, -86], [156, -112], [150, -138]],
  },
  {
    id: 'camp-out', name: 'Winter Trail', width: 2.8,
    points: [[-132, -72], [-144, -81], [-158, -87], [-172, -92], [-184, -97], [-194, -100]],
  },
  {
    id: 'cabin-camp', name: 'Old Survey Path', width: 1.6,
    points: [[-72, 58], [-88, 36], [-102, 12], [-114, -16], [-124, -44], [-132, -72]],
  },
];

/** Shortest distance from (x, z) to any trail centerline, and that trail. */
export function trailDistance(x: number, z: number): { d: number; trail: Trail | null } {
  let best = Infinity;
  let bestTrail: Trail | null = null;
  for (const t of TRAILS) {
    const p = t.points;
    for (let i = 0; i < p.length - 1; i++) {
      const d = segDist(x, z, p[i][0], p[i][1], p[i + 1][0], p[i + 1][1]);
      if (d < best) {
        best = d;
        bestTrail = t;
      }
    }
  }
  return { d: best, trail: bestTrail };
}

export function segDist(px: number, pz: number, ax: number, az: number, bx2: number, bz: number): number {
  const vx = bx2 - ax;
  const vz = bz - az;
  const wx = px - ax;
  const wz = pz - az;
  const l2 = vx * vx + vz * vz;
  const t = l2 > 0 ? Math.max(0, Math.min(1, (wx * vx + wz * vz) / l2)) : 0;
  const dx = ax + t * vx - px;
  const dz = az + t * vz - pz;
  return Math.sqrt(dx * dx + dz * dz);
}

/* ------------------------------------------------------------- Signposts */

export interface Signpost {
  x: number;
  z: number;
  /** Each board: text and world bearing it points toward (radians, 0 = north, clockwise). */
  boards: { text: string; toward: [number, number] }[];
}

export const SIGNPOSTS: Signpost[] = [
  { x: -136, z: 128, boards: [{ text: 'RANGER CABIN  0.2 km', toward: [-72, 58] }] },
  { x: -66, z: 50, boards: [
    { text: 'RIVER TRAIL · FOOTBRIDGE', toward: [-56, 44] },
    { text: 'LOWER TRAIL · FORD', toward: [-60, 80] },
    { text: 'OLD SURVEY PATH · CAMP', toward: [-88, 36] },
  ] },
  // On the corner between the River Trail and the shed path, facing walkers coming from the cabin.
  { x: -20.4, z: 21, boards: [{ text: 'EQUIPMENT SHED', toward: [shedL.x, shedL.z] }, { text: 'FOOTBRIDGE  0.1 km', toward: [bx - 24, -24] }] },
  { x: bx + 14, z: -52, boards: [{ text: 'RELAY TOWER 3 · RIDGE', toward: [bx + 42, -66] }] },
  { x: fx + 22, z: 128, boards: [{ text: 'RIDGE MEADOW · TOWER', toward: [96, 112] }] },
  { x: 144, z: 30, boards: [{ text: 'RELAY TOWER 3  0.2 km', toward: [150, -26] }] },
];

/** Bearing in degrees (0 = north, clockwise) from a to b. */
export function bearing(ax: number, az: number, bx3: number, bz: number): number {
  const deg = (Math.atan2(bx3 - ax, -(bz - az)) * 180) / Math.PI;
  return (deg + 360) % 360;
}
