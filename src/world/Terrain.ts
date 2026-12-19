/**
 * Seeded heightfield terrain with authored river valley, clearings and trails.
 * Heights are precomputed on a 1 m grid for fast bilinear sampling by physics,
 * vegetation placement and audio.
 */
import * as THREE from 'three';
import { Noise2D, clamp, lerp, smoothstep } from '../core/Noise';
import {
  LANDMARKS, TERRAIN_HALF, WORLD_HALF, riverDepth, riverHalfWidth, riverLevel, riverSignedDistance, trailDistance,
} from './Layout';

export type Surface = 'litter' | 'moss' | 'mud' | 'rock' | 'gravel' | 'wood' | 'water' | 'grass';

export class HeightField {
  readonly half = TERRAIN_HALF;
  readonly res = 1; // meters per sample
  readonly n: number; // samples per side
  readonly heights: Float32Array;
  /** Splat control: R trail, G moss, B gravel/riverbank, A clearing. 0..255 */
  readonly control: Uint8Array;
  readonly controlSize = 512;
  private noise: Noise2D;
  private detail: Noise2D;

  constructor(readonly seed: number) {
    this.noise = new Noise2D(seed);
    this.detail = new Noise2D(seed ^ 0x5bd1e995);
    this.n = Math.round((this.half * 2) / this.res) + 1;
    this.heights = new Float32Array(this.n * this.n);
    const clearingTargets = LANDMARKS.filter((l) => l.clearRadius > 0).map((l) => ({ l, h: this.raw(l.x, l.z) }));
    for (let j = 0; j < this.n; j++) {
      const z = -this.half + j * this.res;
      for (let i = 0; i < this.n; i++) {
        const x = -this.half + i * this.res;
        let h = this.raw(x, z);
        for (const c of clearingTargets) {
          const d = Math.hypot(x - c.l.x, z - c.l.z);
          const m = 1 - smoothstep(c.l.clearRadius * 0.55, c.l.clearRadius * 1.3, d);
          if (m > 0) h = lerp(h, c.h + this.detail.noise(x * 0.15, z * 0.15) * 0.12, m);
        }
        if (Math.abs(x) < WORLD_HALF + 10 && Math.abs(z) < WORLD_HALF + 10) {
          const td = trailDistance(x, z);
          if (td.trail) h -= 0.12 * (1 - smoothstep(td.trail.width * 0.3, td.trail.width * 0.9, td.d));
        }
        this.heights[j * this.n + i] = h;
      }
    }
    this.control = this.buildControl();
  }

  /** Raw analytic height before clearing flattening. */
  raw(x: number, z: number): number {
    const nz = this.noise;
    // A broad subarctic valley floor: gentle swells and kettle hollows.
    const rolling = nz.fbm(x / 190, z / 190, 4) * 7 + nz.fbm(x / 48 + 11, z / 48 - 7, 3) * 2.0 + nz.fbm(x / 11, z / 11, 2) * 0.3;
    const ridgeMask = smoothstep(68, 178, x);
    const ridge = ridgeMask * (40 + nz.ridged(x / 130 + 3, z / 130) * 16 + Math.sin(z / 70) * 4);
    const edge = Math.max(Math.abs(x), Math.abs(z));
    // Low morainal rises at the edge of the playable area, so the view runs on to the distant ranges.
    const boundary = smoothstep(200, 330, edge) * (6 + nz.ridged(x / 90, z / 90 + 5) * 14);
    let h = 7 + rolling + ridge + boundary;

    // River valley carve
    const sd = riverSignedDistance(x, z);
    const d = Math.abs(sd);
    const L = riverLevel(z);
    const hw = riverHalfWidth(z);
    const dep = riverDepth(z);
    if (d < hw + 50) {
      const bankSlope = 0.42 + 0.5 * Math.exp(-((z + 46) ** 2) / 300);
      const target = d < hw ? L - dep * (1 - (d / hw) ** 2) : L + 0.25 + (d - hw) * bankSlope;
      const m = 1 - smoothstep(hw + 3, hw + 48, d);
      h = lerp(h, target, m);
      if (d >= hw) h = Math.max(h, L + 0.2 + (d - hw) * 0.12);
      else h = Math.min(h, L - dep * (1 - (d / hw) ** 2) + 0.05);
    }
    return h;
  }

  /** Bilinear height sample (terrain only). */
  height(x: number, z: number): number {
    const fx = clamp((x + this.half) / this.res, 0, this.n - 1.001);
    const fz = clamp((z + this.half) / this.res, 0, this.n - 1.001);
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    const tx = fx - i;
    const tz = fz - j;
    const n = this.n;
    const h00 = this.heights[j * n + i];
    const h10 = this.heights[j * n + i + 1];
    const h01 = this.heights[(j + 1) * n + i];
    const h11 = this.heights[(j + 1) * n + i + 1];
    return lerp(lerp(h00, h10, tx), lerp(h01, h11, tx), tz);
  }

  normal(x: number, z: number, out = new THREE.Vector3()): THREE.Vector3 {
    const e = 0.75;
    const hx = this.height(x + e, z) - this.height(x - e, z);
    const hz = this.height(x, z + e) - this.height(x, z - e);
    return out.set(-hx, 2 * e, -hz).normalize();
  }

  /** Slope in radians at (x,z). */
  slope(x: number, z: number): number {
    const n = this.normal(x, z, _n);
    return Math.acos(clamp(n.y, -1, 1));
  }

  /** Water surface height if (x,z) is inside the river channel, else null. */
  water(x: number, z: number): number | null {
    const d = Math.abs(riverSignedDistance(x, z));
    if (d > riverHalfWidth(z) + 1.5) return null;
    return riverLevel(z);
  }

  control01(x: number, z: number): [number, number, number, number] {
    const s = this.controlSize;
    const u = clamp(Math.floor(((x + this.half) / (this.half * 2)) * s), 0, s - 1);
    const v = clamp(Math.floor(((z + this.half) / (this.half * 2)) * s), 0, s - 1);
    const o = (v * s + u) * 4;
    const c = this.control;
    return [c[o] / 255, c[o + 1] / 255, c[o + 2] / 255, c[o + 3] / 255];
  }

  surface(x: number, z: number): Surface {
    const w = this.water(x, z);
    if (w !== null && w > this.height(x, z) + 0.05) return 'water';
    const [trail, moss, gravel, clearing] = this.control01(x, z);
    if (this.slope(x, z) > 0.75) return 'rock';
    if (gravel > 0.5) return 'gravel';
    if (trail > 0.45) return 'mud';
    if (clearing > 0.5) return 'grass';
    if (moss > 0.55) return 'moss';
    return 'litter';
  }

  private buildControl(): Uint8Array {
    const s = this.controlSize;
    const out = new Uint8Array(s * s * 4);
    const dn = this.detail;
    for (let v = 0; v < s; v++) {
      const z = -this.half + ((v + 0.5) / s) * this.half * 2;
      for (let u = 0; u < s; u++) {
        const x = -this.half + ((u + 0.5) / s) * this.half * 2;
        const o = (v * s + u) * 4;
        // Trails (mud), widened with noise so edges are organic.
        let trail = 0;
        if (Math.abs(x) < WORLD_HALF + 12 && Math.abs(z) < WORLD_HALF + 12) {
          const td = trailDistance(x, z);
          if (td.trail) {
            const w = td.trail.width * (0.5 + 0.18 * dn.noise(x * 0.3, z * 0.3));
            trail = 1 - smoothstep(w * 0.45, w, td.d);
          }
        }
        // Riverbank gravel
        const rd = Math.abs(riverSignedDistance(x, z));
        const hw = riverHalfWidth(z);
        const gravel = 1 - smoothstep(hw + 1.0 + dn.noise(x * 0.2, z * 0.2) * 1.5, hw + 4.5, rd);
        // Moss: damp lowlands, north-facing patches
        const damp = 1 - smoothstep(hw + 4, hw + 40, rd);
        const mossN = dn.fbm(x / 26, z / 26, 3) * 0.5 + 0.5;
        const moss = clamp(mossN * 1.25 - 0.35 + damp * 0.35, 0, 1);
        // Clearings: grassy/dirt
        let clearing = 0;
        for (const l of LANDMARKS) {
          if (l.clearRadius <= 0) continue;
          const d = Math.hypot(x - l.x, z - l.z);
          clearing = Math.max(clearing, 1 - smoothstep(l.clearRadius * 0.5, l.clearRadius * 1.1, d + dn.noise(x * 0.1, z * 0.1) * 3));
        }
        out[o] = trail * 255;
        out[o + 1] = moss * 255;
        out[o + 2] = gravel * 255;
        out[o + 3] = clearing * 255;
      }
    }
    return out;
  }
}

const _n = new THREE.Vector3();

/** Builds the render mesh for the detailed terrain with baked AO vertex colors. */
export function buildTerrainGeometry(hf: HeightField, step: number, aoAt: (x: number, z: number) => number): THREE.BufferGeometry {
  const segs = Math.round((hf.half * 2) / step);
  const geo = new THREE.PlaneGeometry(hf.half * 2, hf.half * 2, segs, segs);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    pos.setY(i, hf.height(x, z));
    const ao = aoAt(x, z);
    colors[i * 3] = colors[i * 3 + 1] = colors[i * 3 + 2] = ao;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}
