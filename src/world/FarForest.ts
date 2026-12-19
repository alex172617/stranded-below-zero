/**
 * Distant forest: one draw call of camera-facing tree billboards. It covers
 * the land outside the detailed terrain (spruce and birch stands, open muskeg
 * with scattered black spruce, river-bank spruce), out to a range set by the
 * graphics preset, and it also stands in for every tree of the detailed forest
 * beyond the render distance, where the real trees are no longer drawn. From
 * the air or the tower the valley then reads as one continuous forest instead
 * of a square of trees in empty snow.
 *
 * The billboards turn about their vertical axis to face the camera; the
 * vertex shader hides the stand-ins for real trees that are close enough to be
 * drawn, so no per-frame CPU work is needed.
 */
import * as THREE from 'three';
import { Random } from '../core/Random';
import { Noise2D, smoothstep } from '../core/Noise';
import { TERRAIN_HALF } from './Layout';
import { FADE_HASH_GLSL, type Forest, type ForestSpecies } from './Forest';
import { shared } from '../rendering/Shared';
import type { FarTerrain } from './FarTerrain';
import { IMPOSTOR_TILES, treeImpostorAtlas } from '../rendering/ProceduralTextures';

/** Scales the far forest's tree count to match the detailed forest (measured at the edge). */
const FAR_STOCKING = 2.2;

/** Elevation of the view the billboards are baked from (radians). */
const BAKE_ELEV = (18 * Math.PI) / 180;

/** Height range (m) of the outer trees by species. */
const HEIGHT: Record<ForestSpecies, [number, number]> = { spruce: [12, 21], blackspruce: [4, 9], birch: [9, 15], snag: [8, 15] };

export class FarForest {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.MeshStandardMaterial>;
  readonly count: number;
  private atlas: THREE.Texture;
  private readonly forest: Forest;
  /** Snow cover the atlas was last baked with (it is re-baked as snow builds up). */
  private bakedSnow = -1;

  /**
   * @param range distance (m from the valley centre) the billboards reach
   * @param density vegetation density setting (0.4 – 1.2)
   */
  constructor(forest: Forest, far: FarTerrain, seed: number, range: number, density: number, renderDistance: number) {
    this.forest = forest;
    const rng = new Random(seed ^ 0x51ed270b);
    const clumpN = new Noise2D(seed ^ 0x6a09e667);
    const iPos: number[] = [];
    const iDim: number[] = [];
    const iTile: number[] = [];
    const add = (sp: ForestSpecies, x: number, y: number, z: number, h: number, standIn: boolean) => {
      iPos.push(x, y, z);
      iDim.push(h * 0.5, h, standIn ? 1 : 0);
      iTile.push(IMPOSTOR_TILES[sp] + (rng.next() < 0.5 ? 0 : 1), rng.next());
    };
    // Stand-ins for the detailed forest beyond the render distance.
    for (const t of forest.trees) {
      if (t.height < 2.5) continue;
      add(t.species, t.x, t.y, t.z, t.height, true);
    }
    // The forest outside the detailed terrain.
    const cell = 8 / Math.sqrt(Math.max(0.4, density));
    const H = TERRAIN_HALF - 1;
    for (let gz = -range; gz < range; gz += cell) {
      for (let gx = -range; gx < range; gx += cell) {
        const x = gx + rng.range(0, cell);
        const z = gz + rng.range(0, cell);
        if (Math.abs(x) < H && Math.abs(z) < H) continue;
        // Thin out toward the edge of the range, where the ground darkening takes over.
        if (Math.hypot(x, z) > range * (0.78 + 0.22 * rng.next())) continue;
        const c = far.coverAt(x, z);
        if (c <= 0) continue;
        // Trees grow in clumps with snowy gaps between them, not evenly spread.
        const clump = smoothstep(-0.25, 0.45, clumpN.fbm(x / 38, z / 38, 2) + (c - 0.5) * 0.6);
        // FAR_STOCKING matches the detailed forest's stocking at the terrain edge
        // (about 80 trees a hectare), so there is no step in tree cover there.
        if (rng.next() > c * c * (0.3 + 0.9 * clump) * FAR_STOCKING) continue;
        const roll = rng.next();
        let sp: ForestSpecies;
        if (c < 0.35) sp = roll < 0.8 ? 'blackspruce' : roll < 0.95 ? 'spruce' : 'snag';
        else sp = roll < 0.72 ? 'spruce' : roll < 0.86 ? 'birch' : roll < 0.96 ? 'blackspruce' : 'snag';
        const [h0, h1] = HEIGHT[sp];
        add(sp, x, far.heightAt(x, z), z, rng.range(h0, h1) * (0.7 + 0.4 * c) * rng.range(0.8, 1.15), false);
      }
    }
    this.count = iPos.length / 3;

    const quad = new THREE.PlaneGeometry(1, 1);
    quad.translate(0, 0.5, 0);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = quad.index;
    geo.setAttribute('position', quad.getAttribute('position'));
    geo.setAttribute('uv', quad.getAttribute('uv'));
    geo.setAttribute('iPos', new THREE.InstancedBufferAttribute(new Float32Array(iPos), 3));
    geo.setAttribute('iDim', new THREE.InstancedBufferAttribute(new Float32Array(iDim), 3));
    geo.setAttribute('iTile', new THREE.InstancedBufferAttribute(new Float32Array(iTile), 2));
    geo.instanceCount = this.count;

    this.atlas = treeImpostorAtlas(seed + 91);
    const mat = new THREE.MeshStandardMaterial({ map: this.atlas, roughness: 0.92, metalness: 0 });
    mat.userData.noSnow = true;
    void renderDistance; // the fade band comes from the forest (forest.uFade)
    const uFade = forest.uFade;
    mat.onBeforeCompile = (s) => {
      s.uniforms.uFade = uFade;
      s.vertexShader = s.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          attribute vec3 iPos;
          attribute vec3 iDim;
          attribute vec2 iTile;
          uniform vec2 uFade;
          varying float vBbTint;
          varying float vBbFade;`,
        )
        .replace(
          '#include <beginnormal_vertex>',
          `vec3 bbTo = cameraPosition - iPos;
          bbTo.y = 0.0;
          float bbDist = length(bbTo);
          bbTo = bbDist > 0.001 ? bbTo / bbDist : vec3(0.0, 0.0, 1.0);
          vec3 bbRight = vec3(bbTo.z, 0.0, -bbTo.x);
          // A rounded normal, so the sunward side of each crown is lit.
          vec3 objectNormal = normalize(bbTo * 0.75 + vec3(0.0, 0.6, 0.0) + bbRight * position.x * 1.2);`,
        )
        .replace(
          '#include <begin_vertex>',
          `// Stand-ins for detailed trees fade in (dithered, complementary to the real
          // tree fading out) across the fade band, and collapse inside it.
          vBbFade = iDim.z > 0.5 ? smoothstep(uFade.x, uFade.y, bbDist) : 1.0;
          float bbOn = vBbFade > 0.0 ? 1.0 : 0.0;
          vec3 transformed = iPos + (bbRight * position.x * iDim.x + vec3(0.0, position.y * iDim.y - 0.4, 0.0)) * bbOn;
          vBbTint = iTile.y;`,
        )
        .replace('#include <uv_vertex>', '#include <uv_vertex>\nvMapUv = vec2((iTile.x + uv.x) / 8.0, uv.y);');
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', `#include <common>\nvarying float vBbTint;\nvarying float vBbFade;\n${FADE_HASH_GLSL}`)
        .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\nif (treeFadeHash(gl_FragCoord.xy) >= vBbFade) discard;')
        .replace(
          '#include <map_fragment>',
          `// Sampled a little sharper than usual, so needles and snow keep their contrast
          // instead of averaging to grey at a few dozen pixels tall.
          diffuseColor *= texture2D(map, vMapUv, -0.9);
          // The same per-tree tint as the real foliage (Forest.update).
          diffuseColor.rgb *= 0.82 + vBbTint * 0.3;
          // Bright texels are snow lying on the branches: lit as up-facing and
          // barely self-shaded, like the snow on the real trees.
          float bbSnowK = smoothstep(0.35, 0.65, dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722)));
          // Keep thin crowns solid in the smaller mip levels, then cut a crisp edge.
          vec2 bbTex = vMapUv * vec2(1024.0, 256.0);
          float bbLod = log2(max(max(length(dFdx(bbTex)), length(dFdy(bbTex))), 1.0));
          float bbA = diffuseColor.a * (1.0 + bbLod * 0.3);
          bbA = (bbA - 0.5) / max(fwidth(bbA), 0.0001) + 0.5;
          if (bbA < 0.5) discard;
          diffuseColor.a = 1.0;`,
        )
        .replace(
          '#include <normal_fragment_begin>',
          `#include <normal_fragment_begin>
          normal = normalize(mix(normal, (viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz, bbSnowK * 0.85));`,
        )
        .replace(
          '#include <lights_fragment_end>',
          `#include <lights_fragment_end>
          // A real crown shades most of itself: much less direct and sky light
          // than a flat card facing the camera would get.
          reflectedLight.directDiffuse *= mix(1.1, 1.2, bbSnowK);
          reflectedLight.indirectDiffuse *= mix(1.06, 1.12, bbSnowK);`,
        );
    };
    mat.customProgramCacheKey = () => 'far-forest-v5';
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.name = 'far-forest';
  }

  /** The fade band follows the forest's render distance (Forest.setRenderDistance). */
  setRenderDistance(_d: number) {}

  /**
   * Bakes the billboard atlas from the real tree models with their real bark,
   * needle and snow materials (two variants per species), so distant trees
   * carry the same snow and colour as near ones. Lit by a flat ambient of
   * intensity pi, so the bake holds albedo; the billboard shader lights it.
   * Transparent texels take their neighbours' colour so mip levels do not
   * darken the edges. Re-baked when the snow cover has changed.
   */
  bake(renderer: THREE.WebGLRenderer) {
    const snow = shared.uSnow.value;
    if (Math.abs(snow - this.bakedSnow) < 0.08) return;
    this.bakedSnow = snow;
    const TW = 128;
    const TH = 256;
    const W = TW * 8;
    const rt = new THREE.WebGLRenderTarget(W, TH, { samples: 4, colorSpace: THREE.SRGBColorSpace });
    const scene = new THREE.Scene();
    const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -60, 60);
    const prevTarget = renderer.getRenderTarget();
    const prevAuto = renderer.autoClear;
    const prevClear = renderer.getClearColor(new THREE.Color());
    const prevAlpha = renderer.getClearAlpha();
    const prevShadow = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(rt);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.autoClear = false;
    for (const src of this.forest.impostorSources) {
      const tile = IMPOSTOR_TILES[src.species] + src.slot;
      const h = src.model.height;
      // Seen from 18 degrees above, as distant trees mostly are (from the air or a
      // ridge), so the snow lying on the branches shows. Framed like the billboard
      // quad: h/2 wide and h tall, the base 0.4 m above the bottom edge.
      const yc = (h - 0.4) / 2;
      const ce = Math.cos(BAKE_ELEV);
      cam.position.set(0, yc + Math.sin(BAKE_ELEV) * 30, Math.cos(BAKE_ELEV) * 30);
      cam.lookAt(0, yc, 0);
      const bottom = -(yc + 0.4) * ce;
      cam.left = -h / 4;
      cam.right = h / 4;
      cam.bottom = bottom;
      cam.top = bottom + h;
      cam.updateProjectionMatrix();
      scene.clear();
      scene.add(new THREE.AmbientLight(0xffffff, Math.PI));
      scene.add(new THREE.Mesh(src.model.trunk, src.bark));
      if (src.leaf && src.model.foliage) scene.add(new THREE.Mesh(src.model.foliage, src.leaf));
      rt.viewport.set(tile * TW, 0, TW, TH);
      renderer.setRenderTarget(rt);
      renderer.render(scene, cam);
    }
    const px = new Uint8Array(W * TH * 4);
    renderer.readRenderTargetPixels(rt, 0, 0, W, TH, px);
    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAuto;
    renderer.setClearColor(prevClear, prevAlpha);
    renderer.shadowMap.autoUpdate = prevShadow;
    rt.dispose();
    dilate(px, W, TH, 8);
    const tex = new THREE.DataTexture(px, W, TH, THREE.RGBAFormat, THREE.UnsignedByteType);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    const old = this.atlas;
    this.atlas = tex;
    this.mesh.material.map = tex;
    this.mesh.material.needsUpdate = true;
    old.dispose();
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.atlas.dispose();
  }
}

/** Spreads colour into transparent texels (alpha untouched), one pixel per pass. */
function dilate(px: Uint8Array, w: number, h: number, passes: number) {
  const solid = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) solid[i] = px[i * 4 + 3] > 8 ? 1 : 0;
  const nb = [1, -1, w, -w];
  for (let p = 0; p < passes; p++) {
    const next = solid.slice();
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (solid[i]) continue;
        let r = 0, g = 0, b = 0, n = 0;
        for (const o of nb) {
          const j = i + o;
          if (!solid[j]) continue;
          r += px[j * 4]; g += px[j * 4 + 1]; b += px[j * 4 + 2]; n++;
        }
        if (n) {
          px[i * 4] = r / n; px[i * 4 + 1] = g / n; px[i * 4 + 2] = b / n;
          next[i] = 1;
        }
      }
    }
    solid.set(next);
  }
}
