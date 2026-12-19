/**
 * Procedural tree generator for the Alaskan boreal forest (taiga). Produces a
 * bark trunk mesh (with root flare, bends, lean and dead branch stubs) and a
 * crown mesh of alpha-tested branch cards with volumetric normals:
 *  - spruce: white spruce, a narrow dark spire
 *  - blackspruce: stunted, leaning black spruce of the muskeg, with a club top
 *  - birch: leafless paper birch, white trunk and a crown of bare twigs
 *  - snag: fire-killed spruce, bare and broken
 */
import * as THREE from 'three';
import { Random } from '../core/Random';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export type Species = 'spruce' | 'blackspruce' | 'birch' | 'snag';

export interface TreeModel {
  species: Species;
  trunk: THREE.BufferGeometry;
  foliage: THREE.BufferGeometry | null;
  height: number;
  /** Trunk radius at chest height, for collision. */
  radius: number;
}

interface SpeciesParams {
  height: [number, number];
  radius: [number, number];
  crownBase: [number, number];
  whorlSpacing: number;
  perWhorl: [number, number];
  maxBranch: number;
  cardWidth: number;
  droop: number;
  upturn: number;
  flare: number;
  buttress: number;
  stubs: number;
  /** Dead stub length range (m). */
  stubLen: [number, number];
  /** Crown silhouette: narrow cone, club-topped spire, or rounded deciduous crown. */
  shape: 'cone' | 'club' | 'round' | 'none';
  /** Maximum lean of the stem at the top (m), for the "drunken" muskeg spruce. */
  lean: number;
  broken?: boolean;
}

const PARAMS: Record<Species, SpeciesParams> = {
  spruce: { height: [13, 23], radius: [0.16, 0.3], crownBase: [0.02, 0.08], whorlSpacing: 0.4, perWhorl: [4, 5], maxBranch: 2.2, cardWidth: 1.15, droop: 0.5, upturn: 0.35, flare: 0.25, buttress: 0.03, stubs: 8, stubLen: [0.3, 0.9], shape: 'cone', lean: 0.3 },
  blackspruce: { height: [4, 10], radius: [0.05, 0.11], crownBase: [0.0, 0.05], whorlSpacing: 0.27, perWhorl: [3, 5], maxBranch: 0.8, cardWidth: 0.62, droop: 0.7, upturn: 0.05, flare: 0.15, buttress: 0, stubs: 3, stubLen: [0.15, 0.4], shape: 'club', lean: 1.1 },
  birch: { height: [9, 16], radius: [0.1, 0.19], crownBase: [0.38, 0.55], whorlSpacing: 0.85, perWhorl: [2, 3], maxBranch: 3.0, cardWidth: 2.3, droop: -0.55, upturn: 0.25, flare: 0.2, buttress: 0.02, stubs: 8, stubLen: [0.3, 1.0], shape: 'round', lean: 0.8 },
  snag: { height: [7, 17], radius: [0.12, 0.24], crownBase: [1, 1], whorlSpacing: 1, perWhorl: [0, 0], maxBranch: 0, cardWidth: 0, droop: 0, upturn: 0, flare: 0.25, buttress: 0.03, stubs: 30, stubLen: [0.2, 0.9], shape: 'none', lean: 0.6, broken: true },
};

export function generateTree(species: Species, seed: number, lod: 0 | 1): TreeModel {
  const p = PARAMS[species];
  const r = new Random(seed);
  const height = r.range(p.height[0], p.height[1]);
  const R = r.range(p.radius[0], p.radius[1]);
  const bendA = r.range(0, Math.PI * 2);
  const bendAmt = r.range(0.1, 0.5) * Math.min(1, height / 14);
  const leanA = r.range(0, Math.PI * 2);
  const leanAmt = r.range(0.1, 1) * p.lean;
  const lobePhase = r.range(0, 6.28);
  const lobes = r.int(4, 6);
  const topH = p.broken ? height : height;

  const axis = (h: number) => {
    const t = h / height;
    const b = Math.sin(t * Math.PI * 0.9) * bendAmt + Math.sin(t * 9 + bendA) * 0.08 * bendAmt;
    // Permafrost heave tips muskeg spruce over: a lean that grows up the stem.
    const ln = leanAmt * t * t;
    return new THREE.Vector3(Math.cos(bendA) * b + Math.cos(leanA) * ln, h, Math.sin(bendA) * b + Math.sin(leanA) * ln);
  };
  const radiusAt = (h: number, ang: number) => {
    const t = Math.min(1, h / topH);
    let rad = R * Math.pow(1 - t, 0.85) + 0.03;
    const flare = R * p.flare * Math.exp(-Math.max(0, h) / (0.55 + 0.6 * R));
    const lobe = 1 + p.buttress * Math.pow(Math.max(0, Math.sin(lobes * ang + lobePhase)), 2) * Math.exp(-Math.max(0, h) / 1.4) * 2.4;
    rad = (rad + flare) * lobe;
    return rad;
  };

  /* ---------------- Trunk */
  const thin = R < 0.14;
  const radial = lod === 0 ? (thin ? 7 : 10) : thin ? 5 : 6;
  const heights: number[] = [-1.2];
  let h = 0;
  const top = p.broken ? height : height * 0.995;
  while (h < top) {
    heights.push(h);
    h += h < 4 ? 0.6 : lod === 0 ? Math.max(1.5, height / 18) : height / 7;
  }
  heights.push(top);
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const repeatU = Math.max(1, Math.round((2 * Math.PI * R) / (species === 'birch' ? 0.7 : 1.4)));
  for (let ri = 0; ri < heights.length; ri++) {
    const hh = heights[ri];
    const c = axis(Math.max(0, hh));
    for (let s = 0; s <= radial; s++) {
      const a = (s / radial) * Math.PI * 2;
      let rad = radiusAt(Math.max(0, hh), a);
      if (p.broken && ri === heights.length - 1) rad *= 0.6 + 0.4 * Math.abs(Math.sin(a * 3 + seed));
      const y = p.broken && ri === heights.length - 1 ? hh - Math.abs(Math.sin(a * 2.5 + seed)) * 1.6 : hh;
      pos.push(c.x + Math.cos(a) * rad, y, c.z + Math.sin(a) * rad);
      uv.push((s / radial) * repeatU, hh / (species === 'birch' ? 1.4 : 1.6));
    }
  }
  for (let ri = 0; ri < heights.length - 1; ri++) {
    for (let s = 0; s < radial; s++) {
      const a = ri * (radial + 1) + s;
      const b = a + radial + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  let trunk = new THREE.BufferGeometry();
  trunk.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  trunk.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  trunk.setIndex(idx);
  trunk.computeVertexNormals();

  // Dead branch stubs on the lower trunk (characteristic of old-growth firs)
  if (lod === 0 && p.stubs > 0) {
    const parts: THREE.BufferGeometry[] = [trunk];
    const crownStart = height * (p.crownBase[0] + p.crownBase[1]) * 0.5;
    for (let i = 0; i < p.stubs; i++) {
      const sh = r.range(height * 0.15, Math.min(crownStart, height * 0.92));
      const a = r.range(0, Math.PI * 2);
      const len = r.range(p.stubLen[0], p.stubLen[1]);
      const thick = r.range(0.015, 0.04) * Math.min(2, R / 0.12);
      const g = new THREE.CylinderGeometry(thick * 0.4, thick, len, 4, 1, true);
      g.translate(0, len / 2, 0);
      // Birch limbs reach upward; dead spruce stubs stick out or droop.
      g.rotateZ(-Math.PI / 2 + (species === 'birch' ? r.range(0.5, 0.9) : r.range(-0.5, 0.15)));
      g.rotateY(-a);
      const c = axis(sh);
      const rad = radiusAt(sh, a) * 0.9;
      g.translate(c.x + Math.cos(a) * rad, sh, c.z + Math.sin(a) * rad);
      g.deleteAttribute('normal');
      g.computeVertexNormals();
      parts.push(g.toNonIndexed());
    }
    trunk = mergeGeometries([trunk.toNonIndexed(), ...parts.slice(1)], false) ?? trunk;
  }

  /* ---------------- Foliage cards */
  let foliage: THREE.BufferGeometry | null = null;
  if (p.maxBranch > 0) {
    const fp: number[] = [];
    const fn: number[] = [];
    const fu: number[] = [];
    const fi: number[] = [];
    const crownBase = height * r.range(p.crownBase[0], p.crownBase[1]);
    const spacing = p.whorlSpacing * (lod === 0 ? 1 : 1.9);
    const segs = lod === 0 ? 3 : 1;
    let wh = crownBase;
    let whorl = 0;
    while (wh < height - 0.3) {
      const t = (wh - crownBase) / (height - crownBase); // 0 at crown base, 1 at top
      // Crown silhouette per species.
      let envelope = 1;
      if (p.shape === 'cone') {
        // White spruce: a narrow, even cone right down to the snow.
        envelope = Math.pow(1 - t, 0.95) * (0.85 + 0.15 * Math.min(1, t * 8)) * r.range(0.85, 1.1);
      } else if (p.shape === 'club') {
        // Black spruce: short, drooping branches with gaps, and a dense "club" near the top.
        envelope = Math.pow(1 - t, 0.5) * 0.7 * r.range(0.6, 1.2);
        if (r.chance(0.22) && t < 0.75) envelope *= 0.3;
        if (t > 0.72 && t < 0.94) envelope = Math.max(envelope, 1.05);
      } else if (p.shape === 'round') {
        // Birch: a rounded, open crown of upswept limbs.
        envelope = Math.pow(Math.sin(Math.min(1, t * 1.05) * Math.PI), 0.7) * r.range(0.7, 1.1) + 0.15;
      }
      const n = r.int(p.perWhorl[0], p.perWhorl[1]);
      const rot = r.range(0, Math.PI * 2);
      for (let b = 0; b < n; b++) {
        const a = rot + (b / n) * Math.PI * 2 + r.range(-0.35, 0.35);
        const L = Math.max(p.maxBranch * 0.3, p.maxBranch * envelope * r.range(0.75, 1.15)) + p.maxBranch * 0.15;
        const c = axis(wh);
        const base = new THREE.Vector3(c.x + Math.cos(a) * radiusAt(wh, a) * 0.6, wh, c.z + Math.sin(a) * radiusAt(wh, a) * 0.6);
        const droop = p.droop * (0.6 + 0.8 * (1 - t)) * r.range(0.7, 1.3);
        const upturn = p.upturn * r.range(0.6, 1.2);
        const width = p.cardWidth * (0.55 + 0.45 * Math.min(1, L / p.maxBranch)) * r.range(0.85, 1.15) * (lod === 0 ? 1 : 1.35);
        // two crossing cards per branch for volume
        const tilts = lod === 0 ? [r.range(-0.15, 0.15), r.range(0.85, 1.15)] : [r.range(0.2, 0.5)];
        for (const tilt of tilts) addCard(base, a, L, width * (tilt > 0.5 ? 0.85 : 1), droop, upturn, tilt, segs);
      }
      wh += spacing * r.range(0.75, 1.25) * (1 + t * 0.2);
      whorl++;
    }
    // A leader tuft at the top (conifers only)
    if (p.shape !== 'round') {
      const tip = axis(height);
      const tl = Math.min(1.6, height * 0.12);
      for (let k = 0; k < 3; k++) addCard(new THREE.Vector3(tip.x, height - tl * 0.9, tip.z), (k / 3) * Math.PI * 2, tl, p.cardWidth * 0.5, -0.9, 0, 1.3, 1);
    }

    function addCard(base: THREE.Vector3, a: number, L: number, width: number, droop: number, upturn: number, tilt: number, nSeg: number) {
      const dir = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
      const side = new THREE.Vector3(-Math.sin(a), 0, Math.cos(a));
      // tilt rotates the card's width vector around the branch axis
      const up = new THREE.Vector3(0, 1, 0);
      const wv = side.clone().multiplyScalar(Math.cos(tilt)).addScaledVector(up, Math.sin(tilt));
      const start = fp.length / 3;
      for (let s = 0; s <= nSeg; s++) {
        const u = s / nSeg;
        const drop = -droop * L * u * u + upturn * L * Math.pow(u, 3) * 0.6 + droop * L * 0.15 * u;
        const center = base.clone().addScaledVector(dir, L * u).add(new THREE.Vector3(0, drop, 0));
        const w = width * (0.35 + 0.65 * Math.sin(Math.min(1, u * 1.2 + 0.1) * Math.PI * 0.5)) * 0.5;
        const p0 = center.clone().addScaledVector(wv, -w);
        const p1 = center.clone().addScaledVector(wv, w);
        for (const pp of [p0, p1]) {
          fp.push(pp.x, pp.y, pp.z);
          // volumetric normal: away from trunk axis, tilted up
          const ax = axis(pp.y);
          const nx = pp.x - ax.x;
          const nz = pp.z - ax.z;
          const nl = Math.hypot(nx, nz) || 1;
          const nv = new THREE.Vector3((nx / nl) * 0.8, 0.75, (nz / nl) * 0.8).normalize();
          fn.push(nv.x, nv.y, nv.z);
        }
        fu.push(u, 0, u, 1);
      }
      for (let s = 0; s < nSeg; s++) {
        const i0 = start + s * 2;
        fi.push(i0, i0 + 2, i0 + 1, i0 + 1, i0 + 2, i0 + 3);
      }
    }

    foliage = new THREE.BufferGeometry();
    foliage.setAttribute('position', new THREE.Float32BufferAttribute(fp, 3));
    foliage.setAttribute('normal', new THREE.Float32BufferAttribute(fn, 3));
    foliage.setAttribute('uv', new THREE.Float32BufferAttribute(fu, 2));
    foliage.setIndex(fi);
    foliage.computeBoundingSphere();
  }

  trunk.computeBoundingSphere();
  return { species, trunk, foliage, height, radius: radiusAt(1.3, 0) * 0.92 };
}
