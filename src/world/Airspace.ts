/**
 * Obstacle heights for the scripted helicopter flights: terrain, tree tops and tall
 * structures. Flight code asks for the highest obstacle near a point, and for a
 * minimum safe altitude along a ground track (slope-limited so climbs and descents
 * stay smooth), so the helicopter never flies through the canopy.
 */
import * as THREE from 'three';

export interface Obstacle {
  x: number;
  z: number;
  /** World height of the top (m). */
  top: number;
}

/** Height function of the ground (m). */
export type GroundFn = (x: number, z: number) => number;

const CELL = 8;

export class Airspace {
  private cells = new Map<number, Obstacle[]>();

  constructor(
    private ground: GroundFn,
    obstacles: Iterable<Obstacle>,
  ) {
    for (const o of obstacles) {
      const k = this.key(Math.floor(o.x / CELL), Math.floor(o.z / CELL));
      let list = this.cells.get(k);
      if (!list) this.cells.set(k, (list = []));
      list.push(o);
    }
  }

  private key(i: number, j: number) {
    return (i + 32768) * 65536 + (j + 32768);
  }

  /** Highest obstacle (ground or obstacle top) within `r` m of (x, z). */
  ceiling(x: number, z: number, r: number): number {
    let top = this.ground(x, z);
    for (let a = 0; a < 8; a++) {
      const ang = (a / 8) * Math.PI * 2;
      top = Math.max(top, this.ground(x + Math.cos(ang) * r, z + Math.sin(ang) * r));
    }
    const i0 = Math.floor((x - r) / CELL), i1 = Math.floor((x + r) / CELL);
    const j0 = Math.floor((z - r) / CELL), j1 = Math.floor((z + r) / CELL);
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        const list = this.cells.get(this.key(i, j));
        if (!list) continue;
        for (const o of list) {
          const dx = o.x - x, dz = o.z - z;
          if (dx * dx + dz * dz <= r * r && o.top > top) top = o.top;
        }
      }
    }
    return top;
  }

  /** Highest obstacle within `r` m of any point of a circle (for orbits). */
  ringCeiling(cx: number, cz: number, radius: number, r: number, samples = 48): number {
    let top = -Infinity;
    for (let s = 0; s < samples; s++) {
      const a = (s / samples) * Math.PI * 2;
      top = Math.max(top, this.ceiling(cx + Math.cos(a) * radius, cz + Math.sin(a) * radius, r));
    }
    return top;
  }

  /**
   * Minimum safe altitude at each point of a ground track: obstacle ceiling within `r`
   * plus `margin`, then limited to `slope` (m of height per m along the track) in both
   * directions, so the aircraft starts climbing before an obstacle and descends gently after it.
   */
  safeProfile(track: { x: number; z: number }[], r: number, margin: number, slope: number): number[] {
    const n = track.length;
    const req = track.map((p) => this.ceiling(p.x, p.z, r) + margin);
    const ds = (i: number) => Math.hypot(track[i].x - track[i - 1].x, track[i].z - track[i - 1].z);
    for (let i = n - 2; i >= 0; i--) req[i] = Math.max(req[i], req[i + 1] - slope * ds(i + 1));
    for (let i = 1; i < n; i++) req[i] = Math.max(req[i], req[i - 1] - slope * ds(i));
    return req;
  }
}

/** Rotor radius plus a margin: obstacles this close (horizontally) must stay below the aircraft. */
export const HELI_CLEAR_RADIUS = 9;
/** Height kept between the skids and the highest obstacle in that radius. */
export const HELI_CLEAR_MARGIN = 8;

/**
 * Flight path for a landing approach: follows the horizontal `track` (x, z waypoints, the
 * last one over the landing spot) at `nominal[i]` metres above `land.y` at waypoint i, but
 * never below the safe profile, then descends vertically onto `land`.
 */
export function approachPath(
  air: Airspace,
  track: THREE.Vector2[],
  nominal: number[],
  land: THREE.Vector3,
  step = 4,
): THREE.CatmullRomCurve3 {
  const flat = new THREE.CatmullRomCurve3(track.map((p) => new THREE.Vector3(p.x, 0, p.y)), false, 'centripetal');
  const n = Math.max(8, Math.ceil(flat.getLength() / step));
  const pts = flat.getSpacedPoints(n);
  // nominal altitude: linear between the samples nearest to each waypoint
  const knots = track.map((w) => {
    let best = 0, bd = Infinity;
    pts.forEach((p, i) => {
      const d = (p.x - w.x) ** 2 + (p.z - w.y) ** 2;
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  });
  const nom = pts.map((_, i) => {
    let k = 0;
    while (k < knots.length - 2 && i > knots[k + 1]) k++;
    const a = knots[k], b = knots[k + 1];
    const f = b > a ? Math.min(1, Math.max(0, (i - a) / (b - a))) : 1;
    return land.y + nominal[k] + (nominal[k + 1] - nominal[k]) * f;
  });
  const safe = air.safeProfile(pts.map((p) => ({ x: p.x, z: p.z })), HELI_CLEAR_RADIUS, HELI_CLEAR_MARGIN, 0.5);
  const path = pts.map((p, i) => new THREE.Vector3(p.x, Math.max(nom[i], safe[i]), p.z));
  // vertical descent from the hover point
  const hover = path[path.length - 1];
  hover.set(land.x, hover.y, land.z);
  const drop = hover.y - land.y;
  for (const f of [0.25, 0.5, 0.75, 0.92]) path.push(new THREE.Vector3(land.x, hover.y - drop * f, land.z));
  path.push(land.clone());
  return new THREE.CatmullRomCurve3(path, false, 'centripetal');
}
