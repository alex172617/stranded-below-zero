/**
 * Uniforms shared by every custom shader (wind, wetness, time) and helpers to
 * inject wind animation into standard three.js materials.
 */
import * as THREE from 'three';

export const shared = {
  uTime: { value: 0 },
  /** xy = horizontal wind direction * strength (0..1.5) */
  uWind: { value: new THREE.Vector2(0.4, 0.15) },
  /** Surface wetness 0..1 driven by rain history. */
  uWetness: { value: 0.6 },
  /** Lightning flash intensity 0..1 (unused in winter; kept for shader compatibility) */
  uFlash: { value: 0 },
  /** Snow cover 0..1 (rises while it snows). */
  uSnow: { value: 0.85 },
  /** Sheltered interiors where snow is not drawn (see addSnow). */
  uShelterA: { value: Array.from({ length: 4 }, () => new THREE.Vector4(0, 0, 0, 0)) },
  uShelterB: { value: Array.from({ length: 4 }, () => new THREE.Vector4(1, 0, 0, 0)) },
  /** Strength of sun glints on snow (follows direct sunlight). */
  uSparkle: { value: 0.5 },
};

/**
 * Scene fog for every material: the usual exponential-squared fog out to the
 * edge of the detailed terrain (330 m), then a much thinner aerial haze, so
 * the valley, the forest beyond it and the distant ranges all fade at the same
 * rate. Within 330 m this is identical to three.js FogExp2. The haze is derived
 * from the fog density (clear air: a light veil at 10 km; blizzard: nothing).
 */
THREE.ShaderChunk.fog_fragment = /* glsl */ `
#ifdef USE_FOG
  #ifdef FOG_EXP2
    float fogSeamD = min(vFogDepth, 330.0);
    float fogNearF = (1.0 - exp(-fogDensity * fogDensity * fogSeamD * fogSeamD)) * (1.0 - 0.65 * smoothstep(400.0, 4000.0, vFogDepth));
    float fogHazeF = 1.0 - exp(-max(vFogDepth - 330.0, 0.0) * (0.00003 + max(fogDensity - 0.0008, 0.0) * 0.11));
    float fogFactor = 1.0 - (1.0 - fogNearF) * (1.0 - fogHazeF);
  #else
    float fogFactor = smoothstep(fogNear, fogFar, vFogDepth);
  #endif
  gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, fogFactor);
#endif
`;

export const WIND_GLSL = /* glsl */ `
uniform float uTime;
uniform vec2 uWind;
vec3 windOffset(vec3 worldBase, float heightFactor, float flutter, float stiffness) {
  float w = length(uWind);
  float phase = dot(worldBase.xz, vec2(0.071, 0.053));
  float gust = 0.6 + 0.4 * sin(uTime * 0.37 + worldBase.x * 0.013) * sin(uTime * 0.23 + worldBase.z * 0.011);
  float sway = sin(uTime * (0.9 + w * 0.6) + phase) * 0.6 + sin(uTime * 1.7 + phase * 1.3) * 0.25;
  vec3 dir = vec3(uWind.x, 0.0, uWind.y);
  vec3 off = (dir * (0.55 + 0.45 * gust) + vec3(uWind.x, 0.0, uWind.y) * sway * 0.6) * heightFactor * stiffness;
  float f = sin(uTime * 6.0 + phase * 7.0 + flutter * 9.0) * flutter * (0.04 + 0.12 * w);
  off += vec3(f * 0.7, f, f * 0.5);
  return off;
}
`;

export interface WindOptions {
  /** Height (object space y) at which sway reaches full strength. */
  height: number;
  /** Overall sway multiplier in meters at full height & wind 1. */
  amount: number;
  /** Use uv.x as flutter factor (branch cards). */
  flutterFromUv?: boolean;
  flutter?: number;
}

/**
 * Adds wind sway to a material (works for InstancedMesh and regular meshes).
 * Returns the same material for chaining. Also used for depth materials so
 * shadows move with the foliage.
 */
export function addWind<T extends THREE.Material>(mat: T, opts: WindOptions): T {
  if (mat.userData.wind) return mat; // already patched (materials can be shared)
  mat.userData.wind = true;
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prev?.call(mat, shader, renderer);
    shader.uniforms.uTime = shared.uTime;
    shader.uniforms.uWind = shared.uWind;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${WIND_GLSL}`)
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          vec3 wbase = vec3(0.0);
          #ifdef USE_INSTANCING
            wbase = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
          #else
            wbase = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
          #endif
          float hf = clamp(position.y / ${opts.height.toFixed(2)}, 0.0, 1.5);
          hf = hf * hf;
          float fl = ${opts.flutterFromUv ? 'uv.x' : '0.0'} * ${(opts.flutter ?? 1).toFixed(2)};
          vec3 off = windOffset(wbase, hf, fl, ${opts.amount.toFixed(3)});
          #ifdef USE_INSTANCING
            // convert world offset to instance-local space (ignores scale skew)
            mat3 im = mat3(instanceMatrix);
            off = inverse(im) * off;
          #endif
          transformed += off;
        }`,
      );
  };
  const key = mat.customProgramCacheKey?.bind(mat);
  mat.customProgramCacheKey = () => `${key ? key() : ''}|wind:${opts.height}:${opts.amount}:${opts.flutterFromUv}:${opts.flutter}`;
  return mat;
}

/**
 * Makes surfaces look wet after rain: darker albedo and lower roughness,
 * scaled by uWetness and how upward-facing the surface is.
 */
export function addWetness<T extends THREE.MeshStandardMaterial>(mat: T, porosity = 0.5): T {
  if (mat.userData.wet) return mat; // already patched (materials can be shared)
  mat.userData.wet = true;
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prev?.call(mat, shader, renderer);
    shader.uniforms.uWetness = shared.uWetness;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uWetness;')
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        float wetK = uWetness * ${porosity.toFixed(2)};
        diffuseColor.rgb *= mix(1.0, 0.62, wetK);
        roughnessFactor = mix(roughnessFactor, 0.32, wetK * 0.8);`,
      );
  };
  const key = mat.customProgramCacheKey?.bind(mat);
  mat.customProgramCacheKey = () => `${key ? key() : ''}|wet:${porosity}`;
  return mat;
}

/* ------------------------------------------------------------------ Snow */

/** Up to four interior volumes (cabin, shed, hut) where no snow is drawn. */
export const MAX_SHELTERS = 4;

export const SNOW_GLSL = /* glsl */ `
uniform float uSnow;
uniform vec4 uShelterA[${MAX_SHELTERS}]; // center x, z, half x, half z
uniform vec4 uShelterB[${MAX_SHELTERS}]; // cos, sin, floor y, interior top y
float snowHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float snowNoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(snowHash(i), snowHash(i+vec2(1,0)), f.x), mix(snowHash(i+vec2(0,1)), snowHash(i+vec2(1,1)), f.x), f.y);
}
float shelterMask(vec3 p) {
  float m = 0.0;
  for (int i = 0; i < ${MAX_SHELTERS}; i++) {
    vec4 a = uShelterA[i]; vec4 b = uShelterB[i];
    if (a.z <= 0.0) continue;
    vec2 d = p.xz - a.xy;
    float lx = d.x * b.x - d.y * b.y;
    float lz = d.x * b.y + d.y * b.x;
    if (abs(lx) < a.z && abs(lz) < a.w && p.y > b.z - 0.6 && p.y < b.w) m = 1.0;
  }
  return m;
}
`;

export interface SnowOptions {
  /** Maximum coverage 0..1. */
  amount?: number;
  /** Lower start of the up-facing ramp (foliage catches snow on gentler tilts). */
  from?: number;
  /** Full coverage at this world-normal y. */
  to?: number;
  /**
   * Double-sided foliage cards: use the unflipped vertex normal and patchy
   * clumps, so a crown is equally snowy from every side (with the face-flipped
   * normal, the half of the crown seen from behind would be bare).
   */
  foliage?: boolean;
}

/**
 * Settles snow on upward-facing surfaces: brighter, rougher, non-metallic,
 * patchy at the edges, scaled by the shared snow cover and never drawn
 * inside sheltered interiors.
 */
export function addSnow<T extends THREE.MeshStandardMaterial>(mat: T, opts: SnowOptions = {}): T {
  if (mat.userData.snow) return mat;
  mat.userData.snow = true;
  const amount = (opts.amount ?? 1).toFixed(2);
  const from = (opts.from ?? 0.35).toFixed(2);
  const to = (opts.to ?? 0.8).toFixed(2);
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prev?.call(mat, shader, renderer);
    shader.uniforms.uSnow = shared.uSnow;
    shader.uniforms.uShelterA = shared.uShelterA;
    shader.uniforms.uShelterB = shared.uShelterB;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSnowWorld;')
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        {
          vec4 swp = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            swp = instanceMatrix * swp;
          #endif
          vSnowWorld = (modelMatrix * swp).xyz;
        }`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vSnowWorld;\n${SNOW_GLSL}`)
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        {
          vec3 sN = inverseTransformDirection(${opts.foliage ? 'normalize(vNormal)' : 'normal'}, viewMatrix);
          float sn = snowNoise(vSnowWorld.xz * 2.3 + vSnowWorld.y * 0.7);
          float sn2 = snowNoise(vSnowWorld.xz * 0.35);
          float cover = smoothstep(${from}, ${to}, sN.y + (sn - 0.5) * 0.3 + (sn2 - 0.5) * 0.2);
          ${opts.foliage ? 'cover *= smoothstep(0.38, 0.62, snowNoise(vSnowWorld.xz * 1.7 + vSnowWorld.y * 1.3));' : ''}
          cover *= clamp(uSnow * 1.15 - 0.1 + (sn2 - 0.5) * 0.25, 0.0, 1.0) * ${amount};
          cover *= 1.0 - shelterMask(vSnowWorld);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.8, 0.84, 0.9) * (0.93 + 0.07 * sn), cover);
          roughnessFactor = mix(roughnessFactor, 0.7, cover);
          metalnessFactor = mix(metalnessFactor, 0.0, cover);
        }`,
      );
  };
  const key = mat.customProgramCacheKey?.bind(mat);
  mat.customProgramCacheKey = () => `${key ? key() : ''}|snow:${amount}:${from}:${to}:${opts.foliage ? 1 : 0}`;
  return mat;
}

/** Patch every standard material under `root` that is not already snowed or opted out. */
export function snowAll(root: THREE.Object3D, opts: SnowOptions = {}) {
  root.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
    if (!m) return;
    for (const mat of Array.isArray(m) ? m : [m]) {
      if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
      if (mat.userData.snow || mat.userData.noSnow || mat.transparent) continue;
      if (mat.userData.custom) continue;
      addSnow(mat, opts);
      mat.needsUpdate = true;
    }
  });
}
