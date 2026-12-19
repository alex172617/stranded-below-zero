/**
 * Boreal forest placement and rendering. Trees are placed with seeded jittered
 * sampling across noise-driven stand types (open muskeg with scattered black
 * spruce, mixed spruce and birch woods, dense white spruce along the river and
 * an old burn of standing dead trees), respecting clearings, trails, the river
 * and slope. They are drawn as instanced meshes with two levels of detail
 * re-partitioned around the camera.
 */
import * as THREE from 'three';
import { Random } from '../core/Random';
import { Noise2D, smoothstep } from '../core/Noise';
import { HeightField } from './Terrain';
import { LANDMARKS, riverHalfWidth, riverSignedDistance, trailDistance } from './Layout';
import { generateTree, type Species, type TreeModel } from './TreeGenerator';
import { addSnow, addWetness, addWind } from '../rendering/Shared';
import type { Assets } from '../core/Assets';
import { bareTwigTexture, birchBarkTexture, needleBranchTexture } from '../rendering/ProceduralTextures';

export type ForestSpecies = Species;

export interface TreeInstance {
  species: ForestSpecies;
  variant: number;
  x: number;
  y: number;
  z: number;
  rot: number;
  scale: number;
  radius: number;
  height: number;
  tint: number;
  /** Cut down during play: no longer drawn. */
  felled?: boolean;
}

const VARIANTS: Record<ForestSpecies, number> = { spruce: 4, blackspruce: 5, birch: 3, snag: 3 };
/** Minimum spacing to other trees (m). */
const GAP: Record<ForestSpecies, number> = { spruce: 3.2, blackspruce: 1.9, birch: 2.4, snag: 2.4 };
/** Ambient-occlusion footprint radius (m) and strength. */
const AO: Record<ForestSpecies, [number, number]> = { spruce: [4, 0.26], blackspruce: [1.6, 0.12], birch: [2.4, 0.08], snag: [1.4, 0.05] };

interface VariantMeshes {
  /** Meshes per LOD tier, nearest first. */
  lods: THREE.InstancedMesh<THREE.BufferGeometry, THREE.Material | THREE.Material[]>[][];
  /** Upper distance of every tier but the last (which runs to the render distance). */
  dists: number[];
  instances: TreeInstance[];
}

export class Forest {
  readonly group = new THREE.Group();
  readonly trees: TreeInstance[] = [];
  private variants = new Map<string, VariantMeshes>();
  private lastUpdate = new THREE.Vector3(1e9, 0, 0);
  /** Camera position of the last LOD update. */
  readonly lastCamera = new THREE.Vector3();
  lod0Distance = 75;
  renderDistance = 340;
  /**
   * Distance band (m, horizontal) over which real trees dissolve into the far
   * billboards: both use the same screen-space dither, complementary, so the
   * swap has no hard line and no gap or double tree. Shared with FarForest.
   */
  readonly uFade = { value: new THREE.Vector2(300, 336) };
  /** Two variants of each species, for baking the far billboards from the real trees. */
  readonly impostorSources: { species: ForestSpecies; slot: number; model: TreeModel; bark: THREE.Material; leaf: THREE.Material | null }[] = [];
  private models: TreeModel[] = [];
  private textures: THREE.Texture[] = [];
  /** Ambient-occlusion grid (2 m) baked from tree positions. */
  private ao: Float32Array;
  private aoN: number;

  constructor(private hf: HeightField, private seed: number, density: number) {
    this.place(density);
    this.aoN = Math.ceil((hf.half * 2) / 2) + 1;
    this.ao = new Float32Array(this.aoN * this.aoN).fill(1);
    this.bakeAO();
  }

  private place(density: number) {
    const rng = new Random(this.seed ^ 0x7f4a7c15);
    const standN = new Noise2D(this.seed ^ 0x1234567);
    const burnN = new Noise2D(this.seed ^ 0x2468ace);
    const hf = this.hf;
    const grid = new Map<number, TreeInstance[]>();
    const tryPlace = (species: ForestSpecies, x: number, z: number, scale: number) => {
      if (Math.abs(x) > hf.half - 6 || Math.abs(z) > hf.half - 6) return false;
      const small = species === 'blackspruce';
      for (const l of LANDMARKS) {
        const r = l.clearRadius > 0 ? l.clearRadius * (small ? 0.95 : 1.05) : 0;
        if (r > 0 && Math.hypot(x - l.x, z - l.z) < r) return false;
      }
      const rd = Math.abs(riverSignedDistance(x, z));
      if (rd < riverHalfWidth(z) + 2.5) return false;
      if (Math.abs(x) < 215 && Math.abs(z) < 215) {
        const td = trailDistance(x, z);
        if (td.trail && td.d < td.trail.width * 0.5 + (small ? 1.0 : 1.8)) return false;
      }
      if (hf.slope(x, z) > 0.85) return false;
      // spacing against previously placed trees (spatial hash, 8 m cells)
      const cx = Math.floor(x / 8);
      const cz = Math.floor(z / 8);
      for (let j = cz - 1; j <= cz + 1; j++) {
        for (let i = cx - 1; i <= cx + 1; i++) {
          const list = grid.get(i * 4096 + j);
          if (!list) continue;
          for (const t of list) {
            const dx = t.x - x;
            const dz = t.z - z;
            const gap = Math.max(GAP[species], GAP[t.species]);
            if (dx * dx + dz * dz < gap * gap) return false;
          }
        }
      }
      const variant = rng.int(0, VARIANTS[species] - 1);
      const inst: TreeInstance = { species, variant, x, y: hf.height(x, z), z, rot: rng.range(0, Math.PI * 2), scale, radius: 0, height: 0, tint: rng.range(0, 1) };
      this.trees.push(inst);
      const key = cx * 4096 + cz;
      const cellList = grid.get(key);
      if (cellList) cellList.push(inst);
      else grid.set(key, [inst]);
      return true;
    };
    /** Stand type at a point: open muskeg (-1) … dense spruce (+1), plus the burn and river bottom. */
    const stand = (x: number, z: number) => {
      const s = standN.fbm(x / 120, z / 120, 3) * 1.6 + standN.noise(x / 30 + 7, z / 30) * 0.15;
      const wet = 1 - smoothstep(8, 60, Math.abs(riverSignedDistance(x, z)) - riverHalfWidth(z));
      const burn = smoothstep(0.2, 0.36, burnN.fbm(x / 150 + 40, z / 150 - 20, 2)) * (1 - wet);
      const ridge = smoothstep(80, 170, x);
      return { s: s + wet * 0.55, burn, ridge };
    };

    // Canopy: jittered grid, species and density by stand type.
    const cell = 7.5 / Math.sqrt(density);
    for (let gz = -hf.half; gz < hf.half; gz += cell) {
      for (let gx = -hf.half; gx < hf.half; gx += cell) {
        const x = gx + rng.range(0, cell);
        const z = gz + rng.range(0, cell);
        const st = stand(x, z);
        const roll = rng.next();
        let sp: ForestSpecies;
        let p: number;
        if (st.burn > 0.5) {
          // Old burn: standing dead spruce and young birch
          p = 0.55;
          sp = roll < 0.55 ? 'snag' : roll < 0.9 ? 'birch' : 'blackspruce';
        } else if (st.s < -0.15) {
          // Open muskeg: a few stunted black spruce
          p = 0.1 + Math.max(0, st.s + 0.5) * 0.25;
          sp = roll < 0.85 ? 'blackspruce' : roll < 0.95 ? 'spruce' : 'snag';
        } else if (st.s < 0.25) {
          // Mixed spruce and birch woods (more birch on the drier ridge)
          p = 0.5;
          const birch = 0.25 + st.ridge * 0.25;
          sp = roll < birch ? 'birch' : roll < birch + 0.25 ? 'blackspruce' : roll < 0.96 ? 'spruce' : 'snag';
        } else {
          // Dense white spruce
          p = 0.85;
          sp = roll < 0.8 ? 'spruce' : roll < 0.92 ? 'birch' : roll < 0.97 ? 'blackspruce' : 'snag';
        }
        if (rng.next() > p) continue;
        const scale = sp === 'blackspruce' ? rng.range(0.55, 1.2) : sp === 'spruce' ? rng.range(0.75, 1.15) : rng.range(0.8, 1.15);
        tryPlace(sp, x, z, scale);
      }
    }
    // Black spruce stragglers scattered across the open flats
    const ucell = 6.5 / Math.sqrt(density);
    for (let gz = -hf.half; gz < hf.half; gz += ucell) {
      for (let gx = -hf.half; gx < hf.half; gx += ucell) {
        const x = gx + rng.range(0, ucell);
        const z = gz + rng.range(0, ucell);
        const st = stand(x, z);
        if (st.s > 0.25 || st.burn > 0.5 || rng.next() > 0.22) continue;
        tryPlace('blackspruce', x, z, rng.range(0.45, 1.0));
      }
    }
    // Young spruce and birch at clearing edges give natural transitions
    for (const l of LANDMARKS) {
      if (l.clearRadius <= 0) continue;
      for (let i = 0; i < 14 * density; i++) {
        const a = rng.range(0, Math.PI * 2);
        const d = l.clearRadius * rng.range(1.0, 1.35);
        tryPlace(rng.chance(0.3) ? 'birch' : 'blackspruce', l.x + Math.cos(a) * d, l.z + Math.sin(a) * d, rng.range(0.5, 0.9));
      }
    }
  }

  private bakeAO() {
    const N = this.aoN;
    const half = this.hf.half;
    for (const t of this.trees) {
      const [R0, strength] = AO[t.species];
      const R = R0 * t.scale;
      const ci = Math.round((t.x + half) / 2);
      const cj = Math.round((t.z + half) / 2);
      const cr = Math.ceil(R / 2);
      for (let j = cj - cr; j <= cj + cr; j++) {
        for (let i = ci - cr; i <= ci + cr; i++) {
          if (i < 0 || j < 0 || i >= N || j >= N) continue;
          const dx = i * 2 - half - t.x;
          const dz = j * 2 - half - t.z;
          const d2 = dx * dx + dz * dz;
          this.ao[j * N + i] *= 1 - strength * Math.exp(-d2 / (R * R * 0.35));
        }
      }
    }
  }

  aoAt(x: number, z: number): number {
    const half = this.hf.half;
    const i = Math.min(this.aoN - 1, Math.max(0, Math.round((x + half) / 2)));
    const j = Math.min(this.aoN - 1, Math.max(0, Math.round((z + half) / 2)));
    return 0.55 + 0.45 * this.ao[j * this.aoN + i];
  }

  async build(assets: Assets) {
    const bark = await assets.pbr('bark_brown_02');
    const barkMat = (color: number, sway: number, height: number) => {
      const m = new THREE.MeshStandardMaterial({
        map: bark.map, normalMap: bark.normalMap, roughnessMap: bark.armMap, color,
        roughness: 1, metalness: 0, normalScale: new THREE.Vector2(1.2, 1.2),
      });
      m.color.multiplyScalar(1.45); // the scanned bark albedo is very dark under overcast light
      addWind(m, { height, amount: sway });
      addWetness(m, 0.3);
      addSnow(m, { amount: 0.55, from: 0.45, to: 0.85 });
      return m;
    };
    const birchTex = birchBarkTexture(this.seed + 5);
    this.textures.push(birchTex);
    const birchBark = new THREE.MeshStandardMaterial({ map: birchTex, roughness: 0.92, metalness: 0 });
    addWind(birchBark, { height: 14, amount: 0.35 });
    addSnow(birchBark, { amount: 0.35, from: 0.55, to: 0.9 });
    const needles = (seed: number, hue: number, light: number) => {
      const t = needleBranchTexture(seed, hue, light);
      this.textures.push(t);
      return t;
    };
    const twigs = bareTwigTexture(this.seed + 2, 22, 10, 24);
    this.textures.push(twigs);
    const mats: Record<Species, { bark: THREE.MeshStandardMaterial; leaf: THREE.MeshStandardMaterial | null; depth: THREE.Material | null }> = {
      spruce: { bark: barkMat(0xa49d94, 0.35, 22), ...this.leafMat(needles(this.seed + 1, 140, 14), 22, 0.6, 0.85) },
      blackspruce: { bark: barkMat(0x8a847c, 0.5, 8), ...this.leafMat(needles(this.seed + 3, 118, 11), 8, 0.5, 0.85) },
      birch: { bark: birchBark, ...this.leafMat(twigs, 14, 0.7, 0.1, 0) },
      snag: { bark: barkMat(0xc4beb6, 0.15, 14), leaf: null, depth: null },
    };

    for (const m of Object.values(mats)) {
      addDistanceFade(m.bark, this.uFade);
      if (m.leaf) addDistanceFade(m.leaf, this.uFade);
    }

    for (const t of this.trees) {
      const key = `${t.species}:${t.variant}`;
      let v = this.variants.get(key);
      if (!v) {
        v = { lods: [], dists: [], instances: [] };
        this.variants.set(key, v);
      }
      v.instances.push(t);
    }

    for (const [key, v] of this.variants) {
      const [species, vs] = key.split(':') as [ForestSpecies, string];
      const seed = this.seed * 31 + Number(vs) * 977 + species.length * 131;
      const m0 = generateTree(species, seed, 0);
      const m1 = generateTree(species, seed, 1);
      this.models.push(m0, m1);
      for (const inst of v.instances) {
        inst.radius = m0.radius * inst.scale;
        inst.height = m0.height * inst.scale;
      }
      const cap = v.instances.length;
      const m = mats[species];
      const slot = this.impostorSources.filter((x) => x.species === species).length;
      if (slot < 2) this.impostorSources.push({ species, slot, model: m0, bark: m.bark, leaf: m0.foliage ? m.leaf : null });
      const lod0 = [this.instanced(m0.trunk, m.bark, null, true, cap)];
      const lod1 = [this.instanced(m1.trunk, m.bark, null, false, cap)];
      if (m0.foliage && m.leaf) {
        lod0.push(this.tinted(this.instanced(m0.foliage, m.leaf, m.depth, true, cap), v.instances));
        lod1.push(this.tinted(this.instanced(m1.foliage!, m.leaf, m.depth, false, cap), v.instances));
      }
      v.lods = [lod0, lod1];
      v.dists = [this.lod0Distance];
    }
  }

  private instanced(geo: THREE.BufferGeometry, mat: THREE.Material, depth: THREE.Material | null, shadow: boolean, cap: number) {
    const im = new THREE.InstancedMesh(geo, mat, cap);
    im.count = 0;
    im.frustumCulled = false;
    im.castShadow = shadow;
    im.receiveShadow = true;
    if (depth) im.customDepthMaterial = depth;
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(im);
    return im;
  }

  /** Allocates per-instance colour (foliage tint, refreshed in update()). */
  private tinted<T extends THREE.InstancedMesh<THREE.BufferGeometry, THREE.Material | THREE.Material[]>>(im: T, instances: TreeInstance[]): T {
    const c = new THREE.Color();
    for (let i = 0; i < instances.length; i++) {
      const tt = instances[i].tint;
      c.setHSL(0, 0, 0.82 + tt * 0.3);
      c.r *= 0.96 + tt * 0.06;
      im.setColorAt(i, c);
    }
    return im;
  }

  private leafMat(tex: THREE.Texture, height: number, amount: number, snow: number, mipBoost = 0.3) {
    const leaf = new THREE.MeshStandardMaterial({
      map: tex, alphaTest: 0.42, side: THREE.DoubleSide, roughness: 0.82, metalness: 0,
      color: 0xffffff, alphaToCoverage: true,
    });
    addWind(leaf, { height, amount, flutterFromUv: true, flutter: 1 });
    addFoliageLight(leaf);
    addSnow(leaf, { amount: snow, from: 0.1, to: 0.6, foliage: true });
    if (mipBoost > 0) addMipAlpha(leaf, mipBoost);
    const depth = new THREE.MeshDepthMaterial({ map: tex, alphaTest: 0.42, depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
    addWind(depth, { height, amount, flutterFromUv: true, flutter: 1 });
    if (mipBoost > 0) addMipAlpha(depth, mipBoost);
    return { leaf, depth };
  }

  /** Re-partitions instances between LOD meshes around the camera. */
  update(camPos: THREE.Vector3, force = false) {
    if (!force && camPos.distanceToSquared(this.lastUpdate) < 25) return;
    this.lastUpdate.copy(camPos);
    this.lastCamera.copy(camPos);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();
    const yAxis = new THREE.Vector3(0, 1, 0);
    const rd = this.renderDistance * this.renderDistance;
    for (const v of this.variants.values()) {
      const counts = v.lods.map(() => 0);
      const d2s = v.dists.map((d) => d * d);
      for (let i = 0; i < v.instances.length; i++) {
        const t = v.instances[i];
        const dx = t.x - camPos.x;
        const dz = t.z - camPos.z;
        const d2 = dx * dx + dz * dz;
        if (d2 > rd || t.felled) continue;
        q.setFromAxisAngle(yAxis, t.rot);
        s.setScalar(t.scale);
        p.set(t.x, t.y, t.z);
        m.compose(p, q, s);
        let tier = 0;
        while (tier < d2s.length && d2 >= d2s[tier]) tier++;
        const idx = counts[tier]++;
        for (const im of v.lods[tier]) {
          im.setMatrixAt(idx, m);
          if (im.instanceColor) {
            const c = new THREE.Color();
            const tt = t.tint;
            c.setRGB(0.82 + tt * 0.3, 0.82 + tt * 0.28, 0.8 + tt * 0.22);
            im.setColorAt(idx, c);
          }
        }
      }
      v.lods.forEach((list, tier) => {
        for (const im of list) {
          im.count = counts[tier];
          im.instanceMatrix.needsUpdate = true;
          if (im.instanceColor) im.instanceColor.needsUpdate = true;
        }
      });
    }
  }

  /**
   * A stand-alone copy of one tree for animating it (a tree being felled): the detailed
   * model with the tree's own scale and tint, origin at the foot of the trunk, facing as
   * the tree did (rotation about Y). Each part is a one-instance InstancedMesh with the
   * forest's own geometry and materials, so no new shaders are compiled. Dispose with
   * `disposeTreeObject`.
   */
  treeObject(t: TreeInstance): THREE.Group {
    const g = new THREE.Group();
    const v = this.variants.get(`${t.species}:${t.variant}`);
    if (!v) return g;
    const c = new THREE.Color(0.82 + t.tint * 0.3, 0.82 + t.tint * 0.28, 0.8 + t.tint * 0.22);
    for (const src of v.lods[0]) {
      const im = new THREE.InstancedMesh(src.geometry, src.material, 1);
      im.setMatrixAt(0, new THREE.Matrix4());
      if (src.instanceColor) im.setColorAt(0, c);
      im.castShadow = true;
      im.receiveShadow = true;
      im.customDepthMaterial = src.customDepthMaterial;
      im.frustumCulled = false;
      g.add(im);
    }
    g.rotation.y = t.rot;
    g.scale.setScalar(t.scale);
    return g;
  }

  disposeTreeObject(g: THREE.Object3D) {
    g.removeFromParent();
    g.traverse((o) => o instanceof THREE.InstancedMesh && o.dispose());
  }

  /** Render distance, and the cross-fade band to the billboards just inside it. */
  setRenderDistance(d: number) {
    this.renderDistance = d;
    this.uFade.value.set(d - 40, d - 4);
  }

  setShadows(enabled: boolean) {
    for (const v of this.variants.values()) for (const im of v.lods[0] ?? []) im.castShadow = enabled;
  }

  dispose() {
    for (const m of this.models) {
      m.trunk.dispose();
      m.foliage?.dispose();
    }
    for (const t of this.textures) t.dispose();
    this.group.traverse((o) => {
      if (o instanceof THREE.InstancedMesh) o.dispose();
    });
  }
}

/**
 * Keeps thin needles and twigs from breaking up with distance: each mip level
 * averages thin strokes with transparent space, so alpha is scaled back up by
 * the mip level being sampled before the cutout test (coverage-preserving
 * alpha, after Ben Golus' "Anti-aliased Alpha Test"). Only for dense needle
 * cards: on sparse birch twigs it turns the crown into solid blobs.
 */
function addMipAlpha(mat: THREE.Material, boost: number) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (s, r) => {
    prev.call(mat, s, r);
    s.fragmentShader = s.fragmentShader.replace(
      '#include <alphatest_fragment>',
      `#ifdef USE_MAP
        {
          vec2 texel = vMapUv * vec2(textureSize(map, 0));
          vec2 ddx = dFdx(texel);
          vec2 ddy = dFdy(texel);
          float mipLevel = max(0.0, 0.5 * log2(max(dot(ddx, ddx), dot(ddy, ddy))));
          diffuseColor.a *= 1.0 + mipLevel * ${boost.toFixed(3)};
        }
      #endif
      #include <alphatest_fragment>`,
    );
  };
  const key = mat.customProgramCacheKey?.bind(mat);
  mat.customProgramCacheKey = () => `${key ? key() : ''}|mipAlpha:${boost}`;
}

/** Subtle translucency: brighten foliage facing away from the camera toward the light. */
function addFoliageLight(mat: THREE.Material) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (s, r) => {
    prev.call(mat, s, r);
    s.fragmentShader = s.fragmentShader.replace(
      '#include <lights_fragment_end>',
      `#include <lights_fragment_end>
      reflectedLight.indirectDiffuse *= 1.15;`,
    );
  };
}

/** Screen-space dither shared by the real trees and the far billboards (interleaved gradient noise). */
export const FADE_HASH_GLSL = 'float treeFadeHash(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }';

/**
 * Dissolves an instanced tree material between uFade.x and uFade.y metres
 * (horizontal distance from the camera to the tree's base), with a stable
 * screen-space dither, so the far billboards can take over without a seam.
 */
function addDistanceFade(mat: THREE.Material, uFade: { value: THREE.Vector2 }) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prev?.call(mat, shader, renderer);
    shader.uniforms.uFade = uFade;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform vec2 uFade;\nvarying float vTreeFade;')
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        {
          vec4 fo = vec4(0.0, 0.0, 0.0, 1.0);
          #ifdef USE_INSTANCING
            fo = instanceMatrix * fo;
          #endif
          fo = modelMatrix * fo;
          vTreeFade = smoothstep(uFade.x, uFade.y, length(fo.xz - cameraPosition.xz));
        }`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying float vTreeFade;\n${FADE_HASH_GLSL}`)
      .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\nif (treeFadeHash(gl_FragCoord.xy) < vTreeFade) discard;');
  };
  const key = mat.customProgramCacheKey?.bind(mat);
  mat.customProgramCacheKey = () => `${key ? key() : ''}|treefade`;
}
