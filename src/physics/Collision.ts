/**
 * Lightweight collision world for a walking character. Static obstacles are
 * vertical circles (tree trunks, rocks) and oriented boxes (walls, crates),
 * stored in a uniform spatial grid. Walkable platforms (floors, bridge decks)
 * override the terrain height when the player is above them.
 *
 * A full rigid-body engine (e.g. Rapier) is not needed for a walking
 * character against static geometry; this keeps the build small and
 * deterministic. See DEVELOPMENT.md for the decision record.
 */

export interface Circle {
  kind: 'circle';
  x: number;
  z: number;
  r: number;
  yMin: number;
  yMax: number;
  tag?: string;
}

/** Oriented rectangle in XZ with vertical extent. */
export interface Box {
  kind: 'box';
  x: number;
  z: number;
  hx: number;
  hz: number;
  rot: number; // radians about Y
  yMin: number;
  yMax: number;
  tag?: string;
  enabled?: boolean;
}

export interface Platform {
  x: number;
  z: number;
  hx: number;
  hz: number;
  rot: number;
  /** Top surface height; may be a function of local coordinates (ramps). */
  top: number | ((lx: number, lz: number) => number);
  tag: string;
  surface: 'wood' | 'metal';
  enabled: boolean;
}

type Shape = Circle | Box;

const CELL = 8;

export class CollisionWorld {
  private grid = new Map<number, Shape[]>();
  readonly platforms: Platform[] = [];
  /** Axis-aligned playable bounds. */
  bounds = 196;

  private key(i: number, j: number) {
    return (i + 2048) * 4096 + (j + 2048);
  }

  private insert(s: Shape, ext: number) {
    const i0 = Math.floor((s.x - ext) / CELL);
    const i1 = Math.floor((s.x + ext) / CELL);
    const j0 = Math.floor((s.z - ext) / CELL);
    const j1 = Math.floor((s.z + ext) / CELL);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const k = this.key(i, j);
        const l = this.grid.get(k);
        if (l) l.push(s);
        else this.grid.set(k, [s]);
      }
    }
  }

  addCircle(x: number, z: number, r: number, yMin = -1e3, yMax = 1e3, tag?: string): Circle {
    const c: Circle = { kind: 'circle', x, z, r, yMin, yMax, tag };
    this.insert(c, r);
    return c;
  }

  addBox(x: number, z: number, hx: number, hz: number, rot: number, yMin: number, yMax: number, tag?: string): Box {
    const b: Box = { kind: 'box', x, z, hx, hz, rot, yMin, yMax, tag, enabled: true };
    this.insert(b, Math.hypot(hx, hz));
    return b;
  }

  addPlatform(p: Omit<Platform, 'enabled'> & { enabled?: boolean }): Platform {
    const pl: Platform = { enabled: true, ...p };
    this.platforms.push(pl);
    return pl;
  }

  /** Highest enabled platform top below `maxY` at (x,z), or -Infinity. */
  platformHeight(x: number, z: number, maxY: number): { y: number; platform: Platform | null } {
    let best = -Infinity;
    let bp: Platform | null = null;
    for (const p of this.platforms) {
      if (!p.enabled) continue;
      const c = Math.cos(-p.rot);
      const s = Math.sin(-p.rot);
      const dx = x - p.x;
      const dz = z - p.z;
      const lx = dx * c - dz * s;
      const lz = dx * s + dz * c;
      if (Math.abs(lx) > p.hx || Math.abs(lz) > p.hz) continue;
      const top = typeof p.top === 'number' ? p.top : p.top(lx, lz);
      if (top <= maxY && top > best) {
        best = top;
        bp = p;
      }
    }
    return { y: best, platform: bp };
  }

  /**
   * Resolves a circle of radius `r` at (x,z) spanning [y0,y1] against
   * obstacles. Returns the corrected position.
   */
  resolve(x: number, z: number, r: number, y0: number, y1: number): { x: number; z: number; hit: boolean } {
    let hit = false;
    for (let iter = 0; iter < 3; iter++) {
      let moved = false;
      const i0 = Math.floor((x - r) / CELL);
      const i1 = Math.floor((x + r) / CELL);
      const j0 = Math.floor((z - r) / CELL);
      const j1 = Math.floor((z + r) / CELL);
      const seen = new Set<Shape>();
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const list = this.grid.get(this.key(i, j));
          if (!list) continue;
          for (const s of list) {
            if (seen.has(s)) continue;
            seen.add(s);
            if (s.yMax < y0 || s.yMin > y1) continue;
            if (s.kind === 'circle') {
              const dx = x - s.x;
              const dz = z - s.z;
              const d = Math.hypot(dx, dz);
              const min = r + s.r;
              if (d < min && d > 1e-6) {
                x = s.x + (dx / d) * min;
                z = s.z + (dz / d) * min;
                moved = hit = true;
              }
            } else {
              if (s.enabled === false) continue;
              const c = Math.cos(-s.rot);
              const sn = Math.sin(-s.rot);
              const dx = x - s.x;
              const dz = z - s.z;
              const lx = dx * c - dz * sn;
              const lz = dx * sn + dz * c;
              const cx = Math.max(-s.hx, Math.min(s.hx, lx));
              const cz = Math.max(-s.hz, Math.min(s.hz, lz));
              let px = lx - cx;
              let pz = lz - cz;
              let d = Math.hypot(px, pz);
              let nlx = lx;
              let nlz = lz;
              if (d < 1e-6) {
                // inside the box: push out along the shallowest axis
                const ox = s.hx - Math.abs(lx);
                const oz = s.hz - Math.abs(lz);
                if (ox < oz) nlx = Math.sign(lx || 1) * (s.hx + r);
                else nlz = Math.sign(lz || 1) * (s.hz + r);
              } else if (d < r) {
                px /= d;
                pz /= d;
                nlx = cx + px * r;
                nlz = cz + pz * r;
              } else continue;
              // back to world
              const c2 = Math.cos(s.rot);
              const s2 = Math.sin(s.rot);
              x = s.x + nlx * c2 - nlz * s2;
              z = s.z + nlx * s2 + nlz * c2;
              moved = hit = true;
              d = 0;
            }
          }
        }
      }
      if (!moved) break;
    }
    const b = this.bounds;
    if (x < -b) { x = -b; hit = true; }
    if (x > b) { x = b; hit = true; }
    if (z < -b) { z = -b; hit = true; }
    if (z > b) { z = b; hit = true; }
    return { x, z, hit };
  }

  clear() {
    this.grid.clear();
    this.platforms.length = 0;
  }
}
