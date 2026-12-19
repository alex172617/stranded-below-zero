/**
 * The land beyond the playable valley: a polar mesh out to about 11 km. Next
 * to the valley it continues the snow-covered flats, low rises and the river
 * (frozen over farther out); beyond, foothills climb to a range of glaciated
 * peaks, highest to the north and west (an Alaska Range-like skyline, as seen
 * from the valleys to its south).
 *
 * It meets the detailed terrain exactly along the square edge of that mesh
 * (no step or wall from the air), and exposes its own surface height and a
 * forest-cover map so FarForest can stand trees on it. Past the distance the
 * forest billboards reach, the same cover map darkens the ground instead.
 */
import * as THREE from 'three';
import { Noise2D, clamp, lerp, smoothstep } from '../core/Noise';
import { TERRAIN_HALF, riverDX, riverLevel, riverX } from './Layout';

export type FarDetail = 'low' | 'medium' | 'high';

export interface FarTerrain {
  mesh: THREE.Mesh;
  /** Surface height of the mesh itself (interpolated exactly as it is drawn). */
  heightAt(x: number, z: number): number;
  /** Forest cover 0..1 at a point outside the detailed terrain. */
  coverAt(x: number, z: number): number;
  /** Sets the distance where the forest billboards end and the ground darkening takes over. */
  setForestRange(r: number): void;
}

/** Half-width of the river channel beyond the map edge (m). */
export const FAR_RIVER_HW = 7.5;
const INNER = 240;
const OUTER = 11000;
const MID = 900;

export function farRiverDistance(x: number, z: number): number {
  return Math.abs(x - riverX(z)) / Math.sqrt(1 + riverDX(z) ** 2);
}

export function buildFarTerrain(seed: number, edgeHeight: (x: number, z: number) => number, detail: FarDetail = 'high'): FarTerrain {
  const nz = new Noise2D(seed ^ 0x3c6ef372);
  const H = TERRAIN_HALF;
  const cfg = { low: { step: 12, far: 70, segs: 360 }, medium: { step: 6, far: 120, segs: 600 }, high: { step: 6, far: 130, segs: 640 } }[detail];
  // Ring radii: evenly spaced next to the valley (where the river and forest
  // need the resolution), then spreading out toward the horizon.
  const radii: number[] = [];
  for (let r = INNER; r < MID; r += cfg.step) radii.push(r);
  for (let i = 0; i <= cfg.far; i++) radii.push(MID + (OUTER - MID) * Math.pow(i / cfg.far, 1.7));
  const rings = radii.length - 1;
  const segs = cfg.segs;

  /** Detailed-terrain edge height with the river notch filled in (for the seam blend). */
  const edgeFilled = (cx: number, cz: number) => {
    const rx = riverX(cz);
    const dEdge = Math.abs(cx - rx);
    const h = edgeHeight(cx, cz);
    if (dEdge > 60) return h;
    const a = edgeHeight(clamp(rx - 60, -H, H), cz);
    const b = edgeHeight(clamp(rx + 60, -H, H), cz);
    const fill = lerp(a, b, clamp((cx - (rx - 60)) / 120, 0, 1));
    return lerp(h, Math.max(h, fill), 1 - smoothstep(40, 60, dEdge));
  };

  const raw = (x: number, z: number): number => {
    const rad = Math.hypot(x, z);
    const a = Math.atan2(z, x);
    // Direction weighting: the main range stands to the north and west (-z, -x).
    const north = 0.5 + 0.5 * Math.sin(-a + 0.35); // 1 toward north-northwest
    const rangeK = 0.45 + 0.75 * Math.pow(north, 1.5);
    // A broad lowland, nearly flat: long gentle swells, no lumps.
    let floor = 8 + nz.fbm(x / 800, z / 800, 3) * 9 + nz.fbm(x / 220, z / 220, 2) * 1.5;
    // The river keeps its course across the flats, in a broad, shallow valley.
    const dr = farRiverDistance(x, z);
    const valley = (1 - smoothstep(40, 460, dr)) * (1 - smoothstep(2200, 3200, Math.abs(z)));
    floor = lerp(floor, riverLevel(z) + 1.5 + dr * 0.025, valley * 0.85);
    // Foothills from ~1.5 km: smooth, rounded, forested ridges rising out of the
    // flats (no sharp noise crests, which read as crumpled paper from the air).
    // The range stands behind them from ~4 km, built from a few broad massifs.
    const fh = nz.fbm(x / 1500 + 7, z / 1500 - 3, 3) * 0.5 + 0.5;
    const foot = smoothstep(1500, 4200, rad) * smoothstep(0.35, 0.9, fh) * 380 * (0.55 + 0.45 * rangeK) * (1 - valley);
    const ridge = nz.ridged(x / 3600 + 3, z / 3600, 4);
    const body = nz.fbm(x / 3200 - 4, z / 3200 + 2, 3) * 0.5 + 0.5;
    const massif = smoothstep(0.3, 0.75, nz.fbm(x / 5200 + 9, z / 5200, 2) * 0.5 + 0.5);
    const range = smoothstep(4200, 8200, rad) * rangeK * (200 + body * 900 * (0.4 + massif) + Math.pow(ridge, 1.35) * 1300 * (0.2 + massif));
    let h = floor + foot + range;

    // Seam with the detailed terrain (a square of half-size H). Inside it this
    // mesh sits just below (hidden); outside it starts at exactly the edge height
    // and blends into the far landscape over 180 m.
    const d = Math.max(Math.abs(x), Math.abs(z)) - H;
    if (d <= 0) return edgeHeight(x, z) - 0.35 - smoothstep(0, 30, -d) * 5;
    const cx = clamp(x, -H, H);
    const cz = clamp(z, -H, H);
    const he = lerp(edgeHeight(cx, cz), edgeFilled(cx, cz), smoothstep(0, 25, d)) - 0.35;
    h = he + (h - he) * smoothstep(0, 180, d);
    // River channel, continuing the one in the valley (frozen over beyond ~800 m).
    const fadeZ = 1 - smoothstep(1800, 2400, Math.abs(z));
    if (dr < FAR_RIVER_HW + 40 && fadeZ > 0) {
      const hw = FAR_RIVER_HW;
      const L = riverLevel(z);
      const target = dr < hw ? L - 1.6 * (1 - (dr / hw) ** 2) : L + 0.25 + (dr - hw) * 0.45;
      h = lerp(h, target, (1 - smoothstep(hw + 3, hw + 38, dr)) * fadeZ);
    }
    return h;
  };

  const coverRaw = (x: number, z: number, h: number, up: number): number => {
    // Dense spruce stands with clear edges, and wide open muskeg flats between them.
    const patch = nz.fbm(x / 300 + 5, z / 300, 3) * 0.5 + 0.5;
    const stand = smoothstep(0.44, 0.56, patch);
    const muskeg = smoothstep(0.56, 0.68, nz.fbm(x / 650 - 11, z / 650 + 4, 2) * 0.5 + 0.5);
    const dr = farRiverDistance(x, z);
    // Denser spruce along the river, none on the channel itself.
    const riparian = (1 - smoothstep(14, 120, dr)) * smoothstep(FAR_RIVER_HW + 2, FAR_RIVER_HW + 7, dr);
    const bed = smoothstep(FAR_RIVER_HW + 2, FAR_RIVER_HW + 6, dr);
    // Treeline at a few hundred meters above the valley floor; none on steep ground.
    const treeline = 1 - smoothstep(260, 560, h + nz.noise(x / 300, z / 300) * 120);
    const slope = smoothstep(0.78, 0.93, up);
    return clamp((0.04 + 0.96 * stand * (1 - muskeg * 0.9) + riparian * 0.5) * treeline * slope * bed, 0, 1);
  };

  const cols = segs + 1;
  const heights = new Float32Array((rings + 1) * cols);
  const pos = new Float32Array(heights.length * 3);
  for (let r = 0; r <= rings; r++) {
    const rad = radii[r];
    for (let s = 0; s <= segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      const x = Math.cos(a) * rad;
      const z = Math.sin(a) * rad;
      const h = raw(x, z);
      const i = r * cols + s;
      heights[i] = h;
      pos[i * 3] = x;
      pos[i * 3 + 1] = h;
      pos[i * 3 + 2] = z;
    }
  }
  const idx: number[] = [];
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < segs; s++) {
      const a = r * cols + s;
      const b = a + cols;
      idx.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();

  /** Height on the drawn surface: same quads and triangle split as the index buffer. */
  const heightAt = (x: number, z: number): number => {
    const rad = Math.hypot(x, z);
    if (rad <= radii[0]) return edgeHeight(x, z);
    let lo = 0;
    let hi = rings;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (radii[m] <= rad) lo = m;
      else hi = m;
    }
    const v = clamp((rad - radii[lo]) / (radii[lo + 1] - radii[lo]), 0, 1);
    let ang = Math.atan2(z, x);
    if (ang < 0) ang += Math.PI * 2;
    const fs = (ang / (Math.PI * 2)) * segs;
    const s = Math.min(segs - 1, Math.floor(fs));
    const u = fs - s;
    const a = lo * cols + s;
    const b = a + cols;
    if (u + v <= 1) return heights[a] + u * (heights[a + 1] - heights[a]) + v * (heights[b] - heights[a]);
    return heights[b + 1] + (1 - u) * (heights[b] - heights[b + 1]) + (1 - v) * (heights[a + 1] - heights[b + 1]);
  };
  const coverAt = (x: number, z: number): number => {
    const e = 6;
    const h = heightAt(x, z);
    const dx = heightAt(x + e, z) - heightAt(x - e, z);
    const dz = heightAt(x, z + e) - heightAt(x, z - e);
    const up = (2 * e) / Math.sqrt(dx * dx + dz * dz + 4 * e * e);
    return coverRaw(x, z, h, up);
  };

  // Per-vertex forest cover (the shader turns it into distant forest or snow).
  const nrm = geo.getAttribute('normal') as THREE.BufferAttribute;
  const cover = new Float32Array(nrm.count);
  for (let i = 0; i < nrm.count; i++) cover[i] = coverRaw(pos[i * 3], pos[i * 3 + 2], pos[i * 3 + 1], nrm.getY(i));
  geo.setAttribute('cover', new THREE.BufferAttribute(cover, 1));
  geo.computeBoundingSphere();

  const uForest = { value: new THREE.Vector2(1300, 1800) };
  const uSeamMatch = { value: 0.9 };
  // Same snow albedo and roughness as the detailed terrain (TerrainMaterial), so the two meet without a seam.
  const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color(0.8, 0.84, 0.9), roughness: 0.78, metalness: 0 });
  mat.userData.noSnow = true;
  mat.onBeforeCompile = (s) => {
    s.uniforms.uForest = uForest;
    s.uniforms.uSeamMatch = uSeamMatch;
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float cover;\nvarying float vCover;\nvarying vec3 vFarWorld;\nvarying vec3 vFarN;')
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vCover = cover;
        vFarWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vFarN = normalize(mat3(modelMatrix) * objectNormal);`,
      );
    s.fragmentShader = s.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec2 uForest;
        uniform float uSeamMatch;
        varying float vCover;
        varying vec3 vFarWorld;
        varying vec3 vFarN;
        float fH(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float fN(vec2 p) {
          vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(fH(i), fH(i + vec2(1, 0)), f.x), mix(fH(i + vec2(0, 1)), fH(i + vec2(1, 1)), f.x), f.y);
        }
        float fBm(vec2 p) { return fN(p) * 0.55 + fN(p * 2.1 + 3.7) * 0.3 + fN(p * 4.3 - 1.9) * 0.15; }
        // Rock ribs and gullies: plan-view noise sheared by height, so on steep faces
        // the pattern runs down the fall line instead of in horizontal bands.
        float farDetail(vec3 w) {
          vec2 q = w.xz / 42.0 + vec2(w.y / 150.0, -w.y / 170.0);
          return fBm(q) * 0.65 + fBm(w.xz / 190.0) * 0.35;
        }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float farUp = normalize(vFarN).y;
        float fd = vFarWorld.y > 200.0 ? farDetail(vFarWorld) : 0.5;
        float camDist = length(vFarWorld.xz - cameraPosition.xz);
        // Under the near billboards the snow is only a little shaded; beyond their
        // reach the forest is drawn into the ground as dark, broken stands.
        float forestTone = vCover * 0.12;
        if (vCover > 0.01 && camDist > uForest.x) {
          float stands = fBm(vFarWorld.xz / 14.0) * 0.6 + fBm(vFarWorld.xz / 55.0) * 0.4;
          forestTone = max(forestTone, vCover * smoothstep(uForest.x, uForest.y, camDist) * smoothstep(0.3, 0.62, stands + vCover * 0.25));
        }
        // The detailed terrain's fine relief (1 m) catches less light than this smooth mesh: measured
        // at the seam from the helicopter, its snow came out about 7–10% darker. Match the lowland to it.
        diffuseColor.rgb *= mix(uSeamMatch, 1.0, smoothstep(150.0, 320.0, vFarWorld.y));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.15, 0.18, 0.18), forestTone * 0.85);
        // Snow clings to everything but the steepest faces; there, dark rock shows in ribs.
        float farRock = 1.0 - smoothstep(0.6, 0.86, farUp + (fd - 0.5) * 0.4);
        farRock *= smoothstep(250.0, 420.0, vFarWorld.y);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.13, 0.13, 0.15) * (0.8 + 0.4 * fd), farRock * 0.92);`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        // Wind drifts, as on the detailed terrain but broader, fading out with distance.
        float driftK = 1.0 - smoothstep(500.0, 2500.0, camDist);
        if (driftK > 0.01) {
          vec2 dp = vFarWorld.xz / 11.0;
          float hx = fN(dp + vec2(0.4, 0.0)) - fN(dp - vec2(0.4, 0.0)) + 0.5 * (fN(dp * 0.27 + vec2(0.3, 0.0)) - fN(dp * 0.27 - vec2(0.3, 0.0)));
          float hz = fN(dp + vec2(0.0, 0.4)) - fN(dp - vec2(0.0, 0.4)) + 0.5 * (fN(dp * 0.27 + vec2(0.0, 0.3)) - fN(dp * 0.27 - vec2(0.0, 0.3)));
          normal = normalize(normal + (viewMatrix * vec4(vec3(hx, 0.0, hz) * -0.16 * driftK, 0.0)).xyz);
        }
        // Rock relief only where there is rock to show (above the valley floor).
        if (vFarWorld.y > 200.0) {
          float e = 18.0;
          float d0 = fd;
          float dx = farDetail(vFarWorld + vec3(e, 0.0, 0.0)) - d0;
          float dz = farDetail(vFarWorld + vec3(0.0, 0.0, e)) - d0;
          float dy = farDetail(vFarWorld + vec3(0.0, e, 0.0)) - d0;
          vec3 bumpW = vec3(dx, dy * 0.5, dz) * -1.6 * smoothstep(200.0, 500.0, vFarWorld.y);
          normal = normalize(normal + (viewMatrix * vec4(bumpW, 0.0)).xyz);
        }`,
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        // Less sky fill on the high range only, so its lit and shaded faces separate;
        // the lowland gets the same light as the detailed terrain next to it.
        reflectedLight.indirectDiffuse *= mix(1.0, 0.6, smoothstep(250.0, 650.0, vFarWorld.y));`,
      );
  };
  mat.customProgramCacheKey = () => 'far-terrain-alaska-v6';
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.receiveShadow = false;
  mesh.name = 'far-terrain';
  return {
    mesh,
    heightAt,
    coverAt,
    setForestRange: (r: number) => uForest.value.set(r * 0.72, r * 1.02),
  };
}
