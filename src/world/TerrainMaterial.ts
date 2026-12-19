/**
 * Splat-mapped PBR terrain material. Extends MeshStandardMaterial so it keeps
 * three.js lighting, shadows and fog, but replaces albedo / normal / roughness
 * with a blend of six photographed ground materials stored in texture arrays.
 *
 * Layers: 0 litter, 1 moss, 2 mud, 3 rock, 4 gravel, 5 dirt
 */
import * as THREE from 'three';
import { shared } from '../rendering/Shared';
import { TRAILS, WORLD_HALF } from './Layout';

export function createTerrainMaterial(
  albedo: THREE.DataArrayTexture,
  normal: THREE.DataArrayTexture,
  control: THREE.DataTexture,
  half: number,
  trails: THREE.DataTexture = sharedTrailTexture(),
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 });
  const uniforms = {
    tAlbedo: { value: albedo },
    tNormal: { value: normal },
    tControl: { value: control },
    tTrail: { value: trails },
    uTrailHalf: { value: TRAIL_HALF },
    uHalf: { value: half },
    uWetness: shared.uWetness,
    uTime: shared.uTime,
    uSnow: shared.uSnow,
    uSparkle: shared.uSparkle,
  };
  mat.userData.noSnow = true; // snow is built into this shader
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTWorld;\nvarying vec3 vTWorldNormal;')
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vTWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vTWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2DArray tAlbedo;
        uniform sampler2DArray tNormal;
        uniform sampler2D tControl;
        uniform sampler2D tTrail;
        uniform float uTrailHalf;
        float tGauss(float x) { return exp(-x * x); }
        // Trail field: distance from the nearest trail centreline in half-widths (0 centre, 1 edge, 4+ far away).
        float trailQ(vec2 xz) { return texture2D(tTrail, (xz + uTrailHalf) / (2.0 * uTrailHalf)).r * ${TRAIL_QMAX.toFixed(1)}; }
        // Cross-section of a packed trail: a trench about 25 cm deep with a soft berm of ploughed-aside snow.
        float trailH(float q) { return -0.26 * (1.0 - smoothstep(0.8, 1.04, q)) + 0.07 * tGauss((q - 1.25) / 0.2); }
        uniform float uHalf;
        uniform float uWetness;
        uniform float uSnow;
        uniform float uSparkle;
        varying vec3 vTWorld;
        varying vec3 vTWorldNormal;
        float tHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float tNoise(vec2 p) {
          vec2 i = floor(p); vec2 f = fract(p); f = f*f*(3.0-2.0*f);
          return mix(mix(tHash(i), tHash(i+vec2(1,0)), f.x), mix(tHash(i+vec2(0,1)), tHash(i+vec2(1,1)), f.x), f.y);
        }
        // Two-scale sampling with a noise-driven blend hides texture tiling.
        vec4 sampleL(sampler2DArray t, vec2 uv, float layer, float k) {
          vec4 a = texture(t, vec3(uv, layer));
          vec4 b = texture(t, vec3(uv * 0.37 + vec2(0.31, 0.67), layer));
          return mix(a, b, k);
        }
        vec4 gAlbedo; vec4 gNormal; float gPuddle; float gSnow; float gTrail; float gTrailQ; float gBerm; vec2 gTrailSlope;
        void terrainBlend() {
          vec2 cuv = (vTWorld.xz + uHalf) / (2.0 * uHalf);
          vec4 ctl = texture2D(tControl, cuv);
          float slope = 1.0 - clamp(vTWorldNormal.y, 0.0, 1.0);
          float n1 = tNoise(vTWorld.xz * 0.08);
          float n2 = tNoise(vTWorld.xz * 0.5 + 3.1);
          float k = smoothstep(0.3, 0.7, tNoise(vTWorld.xz * 0.045 + 7.0));
          vec2 uv = vTWorld.xz / 2.6;
          float wLitter = 1.0;
          float wDirt = smoothstep(0.55, 0.85, n1) * 0.7 + ctl.a * 0.6 * (0.6 + 0.4 * n2);
          float wMoss = smoothstep(0.35, 0.75, ctl.g + (n2 - 0.5) * 0.35) * 1.4;
          float wMud = smoothstep(0.15, 0.6, ctl.r + (n2 - 0.5) * 0.25) * 3.0;
          float wGravel = smoothstep(0.2, 0.7, ctl.b + (n1 - 0.5) * 0.3) * 3.5;
          float wRock = smoothstep(0.42, 0.62, slope + (n2 - 0.5) * 0.12) * 5.0;
          float sum = wLitter + wDirt + wMoss + wMud + wGravel + wRock;
          // Sharpen blend using per-layer height (albedo luminance proxy)
          vec4 aL = sampleL(tAlbedo, uv, 0.0, k);
          vec4 aM = sampleL(tAlbedo, uv * 0.8, 1.0, k);
          vec4 aU = sampleL(tAlbedo, uv * 0.9, 2.0, k);
          vec4 aR = sampleL(tAlbedo, uv * 0.45, 3.0, k);
          vec4 aG = sampleL(tAlbedo, uv * 1.4, 4.0, k);
          vec4 aD = sampleL(tAlbedo, uv * 1.1, 5.0, k);
          vec4 nL = sampleL(tNormal, uv, 0.0, k);
          vec4 nM = sampleL(tNormal, uv * 0.8, 1.0, k);
          vec4 nU = sampleL(tNormal, uv * 0.9, 2.0, k);
          vec4 nR = sampleL(tNormal, uv * 0.45, 3.0, k);
          vec4 nG = sampleL(tNormal, uv * 1.4, 4.0, k);
          vec4 nD = sampleL(tNormal, uv * 1.1, 5.0, k);
          // Winter tundra: dead, tawny moss and lichen rather than green.
          aM.rgb = mix(aM.rgb, vec3(dot(aM.rgb, vec3(0.33))) * vec3(1.0, 0.92, 0.78), 0.7);
          // Exposed rock: dark, cold gray schist (pale rock reads as snow under winter light).
          aR.rgb = mix(aR.rgb, vec3(dot(aR.rgb, vec3(0.33))), 0.7) * vec3(0.46, 0.47, 0.5);
          vec4 hgt = vec4(dot(aL.rgb, vec3(0.33)), dot(aM.rgb, vec3(0.33)), dot(aU.rgb, vec3(0.33)), dot(aR.rgb, vec3(0.33)));
          float wl = wLitter / sum, wd = wDirt / sum, wm = wMoss / sum, wu = wMud / sum, wg = wGravel / sum, wr = wRock / sum;
          wl *= 0.6 + hgt.x; wm *= 0.6 + hgt.y; wu *= 0.6 + hgt.z; wr *= 0.6 + hgt.w;
          wg *= 0.6 + dot(aG.rgb, vec3(0.33)); wd *= 0.6 + dot(aD.rgb, vec3(0.33));
          wl = pow(wl, 3.0); wm = pow(wm, 3.0); wu = pow(wu, 3.0); wr = pow(wr, 3.0); wg = pow(wg, 3.0); wd = pow(wd, 3.0);
          float s = wl + wm + wu + wr + wg + wd + 1e-5;
          wl /= s; wm /= s; wu /= s; wr /= s; wg /= s; wd /= s;
          gAlbedo = aL * wl + aM * wm + aU * wu + aR * wr + aG * wg + aD * wd;
          gNormal = nL * wl + nM * wm + nU * wu + nR * wr + nG * wg + nD * wd;
          // Puddles collect in mud where the low-frequency noise is low.
          gPuddle = wu * smoothstep(0.42, 0.3, tNoise(vTWorld.xz * 0.35)) * uWetness;
          // Winter: snow settles on everything but steep faces; trails are packed and grayer.
          gTrailQ = trailQ(vTWorld.xz);
          gTrail = 1.0 - smoothstep(0.85, 1.1, gTrailQ);
          gBerm = tGauss((gTrailQ - 1.28) / 0.25);
          gTrailSlope = vec2(0.0);
          if (gTrailQ < 2.2) {
            // Slope of the trench walls and berm, from the trail field's gradient (in half-widths per metre).
            float e = 0.25;
            vec2 gq = vec2(trailQ(vTWorld.xz + vec2(e, 0.0)) - trailQ(vTWorld.xz - vec2(e, 0.0)), trailQ(vTWorld.xz + vec2(0.0, e)) - trailQ(vTWorld.xz - vec2(0.0, e))) / (2.0 * e);
            float dh = (trailH(gTrailQ + 0.02) - trailH(gTrailQ - 0.02)) / 0.04;
            gTrailSlope = gq * dh;
          }
          float up = vTWorldNormal.y + (n1 - 0.5) * 0.18 + (n2 - 0.5) * 0.08;
          // December snowpack: the ground is fully covered everywhere but steep faces. (uSnow is
          // fresh snow on branches and objects; it never let the forest floor show through.)
          gSnow = smoothstep(0.3, 0.6, up);
          gPuddle = 0.0;
        }`,
      )
      .replace(
        '#include <map_fragment>',
        `terrainBlend();
        vec3 tAlb = gAlbedo.rgb;
        float wetK = uWetness * 0.55 + gPuddle;
        tAlb *= mix(1.0, 0.6, clamp(wetK, 0.0, 1.0));
        diffuseColor.rgb *= tAlb * mix(1.0, gNormal.b, 0.8);
        {
          float sv = tNoise(vTWorld.xz * 1.3);
          vec3 snowCol = vec3(0.8, 0.84, 0.9) * (0.94 + 0.06 * sv);
          // Packed trail: compressed, a little grayer, with two worn tracks and boot-packed patches;
          // the ploughed-aside berm is fresh and slightly brighter.
          float tracks = tGauss((gTrailQ - 0.42) / 0.12);
          float packedN = tNoise(vTWorld.xz * 2.7 + 9.0);
          // Soft shadow where the trench floor meets its walls.
          float corner = tGauss((gTrailQ - 0.9) / 0.1);
          vec3 packedCol = snowCol * vec3(0.8, 0.84, 0.9) * (0.94 + 0.08 * packedN) * (1.0 - tracks * 0.12);
          snowCol = mix(snowCol, packedCol, gTrail) * (1.0 - corner * 0.14);
          snowCol *= 1.0 + gBerm * 0.06;
          diffuseColor.rgb = mix(diffuseColor.rgb, snowCol, gSnow);
        }`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `float roughnessFactor = roughness * gAlbedo.a;
        roughnessFactor = mix(roughnessFactor, 0.35, uWetness * 0.45);
        roughnessFactor = mix(roughnessFactor, 0.04, clamp(gPuddle * 2.0, 0.0, 1.0));
        roughnessFactor = mix(roughnessFactor, mix(0.78, 0.66, gTrail), gSnow);`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        {
          vec2 cell = floor(vTWorld.xz * 70.0);
          float view = floor(dot(normalize(vViewPosition), vec3(9.0, 7.0, 5.0)) * 2.0);
          float glint = step(0.9965, tHash(cell + view * 13.1));
          totalEmissiveRadiance += vec3(1.6) * glint * gSnow * uSparkle * smoothstep(30.0, 4.0, length(vViewPosition));
        }`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `{
          vec3 nm = vec3(gNormal.rg * 2.0 - 1.0, 0.0);
          nm.y = -nm.y;
          nm.xy *= mix(1.0, 0.0, clamp(gPuddle * 2.5, 0.0, 1.0));
          // Snow smooths the ground into soft drifts.
          vec2 sp = vTWorld.xz * 0.7;
          vec2 drift = vec2(tNoise(sp + vec2(0.05, 0.0)) - tNoise(sp - vec2(0.05, 0.0)), tNoise(sp + vec2(0.0, 0.05)) - tNoise(sp - vec2(0.0, 0.05))) * 4.0;
          nm.xy = mix(nm.xy, drift * 0.35, gSnow * 0.85);
          nm.z = sqrt(max(0.0, 1.0 - dot(nm.xy, nm.xy)));
          vec3 N = normalize(vTWorldNormal);
          vec3 T = normalize(cross(N, vec3(0.0, 0.0, 1.0)));
          vec3 B = cross(T, N);
          vec3 wN = normalize(T * nm.x + B * nm.y + N * nm.z);
          // Trench walls and berm of packed trails (heightfield normal of the cross-section).
          wN = normalize(wN + vec3(-gTrailSlope.x, 0.0, -gTrailSlope.y) * gSnow);
          normal = normalize((viewMatrix * vec4(wN, 0.0)).xyz);
        }`,
      );
  };
  mat.customProgramCacheKey = () => 'terrain-winter-v2';
  return mat;
}

export function controlTexture(data: Uint8Array, size: number): THREE.DataTexture {
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.minFilter = THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.needsUpdate = true;
  return t;
}

let trailTex: THREE.DataTexture | null = null;
/** The trails never move, so one field serves every expedition. */
function sharedTrailTexture(): THREE.DataTexture {
  return (trailTex ??= trailTexture());
}

/** Half-extent (m) covered by the trail field. */
const TRAIL_HALF = WORLD_HALF + 8;
/** Distances are stored in trail half-widths, up to this many. */
const TRAIL_QMAX = 4;

/**
 * A sharp field of distance to the nearest trail (about 20 cm per texel, much
 * finer than the 1.3 m control map), so packed trails get crisp edges, a
 * trench and berm, and worn tracks. Rasterised per segment, so it is quick.
 */
export function trailTexture(size = 2048): THREE.DataTexture {
  const data = new Uint8Array(size * size).fill(255);
  const cell = (2 * TRAIL_HALF) / size;
  for (const t of TRAILS) {
    const hw = t.width / 2;
    const reach = hw * TRAIL_QMAX;
    for (let i = 0; i < t.points.length - 1; i++) {
      const [ax, az] = t.points[i];
      const [bx, bz] = t.points[i + 1];
      const vx = bx - ax, vz = bz - az;
      const l2 = vx * vx + vz * vz;
      const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - reach + TRAIL_HALF) / cell));
      const i1 = Math.min(size - 1, Math.ceil((Math.max(ax, bx) + reach + TRAIL_HALF) / cell));
      const j0 = Math.max(0, Math.floor((Math.min(az, bz) - reach + TRAIL_HALF) / cell));
      const j1 = Math.min(size - 1, Math.ceil((Math.max(az, bz) + reach + TRAIL_HALF) / cell));
      for (let j = j0; j <= j1; j++) {
        const z = -TRAIL_HALF + (j + 0.5) * cell;
        for (let ii = i0; ii <= i1; ii++) {
          const x = -TRAIL_HALF + (ii + 0.5) * cell;
          const u = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / l2)) : 0;
          const d = Math.hypot(ax + u * vx - x, az + u * vz - z);
          const v = Math.min(255, Math.round((d / hw / TRAIL_QMAX) * 255));
          const k = j * size + ii;
          if (v < data[k]) data[k] = v;
        }
      }
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RedFormat, THREE.UnsignedByteType);
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}
