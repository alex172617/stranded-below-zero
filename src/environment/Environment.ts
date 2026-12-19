/**
 * Winter time of day, weather and atmosphere. Weather values move gradually
 * toward targets set by a seeded schedule and by mission triggers. The result
 * drives lights, fog, sky, snowfall, snow cover and the cold stress the
 * survival model reads (via `exposure()`).
 *
 * Temperatures and wind are simplified scenario values chosen for a December
 * cold snap and storm in the backcountry south of the Alaska Range (about
 * 62° N). Wind chill uses the published National Weather Service formula (see
 * windChillC).
 */
import * as THREE from 'three';
import { Random } from '../core/Random';
import { clamp, lerp, smoothstep } from '../core/Noise';
import { shared } from '../rendering/Shared';
import type { Sky } from '../world/Sky';
import type { EventBus } from '../core/EventBus';

export type WeatherPreset = 'clear' | 'overcast' | 'flurries' | 'snow' | 'blizzard' | 'clearing';

interface WeatherState {
  cloud: number;
  /** Snowfall intensity 0..1. */
  snow: number;
  /** Wind 0..1.5 (1.5 ≈ 60 km/h sustained). */
  wind: number;
  fog: number;
  /** Extra cooling (°C) from the air mass behind the front. */
  chill: number;
}

const PRESETS: Record<WeatherPreset, WeatherState> = {
  clear: { cloud: 0.16, snow: 0, wind: 0.22, fog: 0.04, chill: 2 },
  overcast: { cloud: 0.72, snow: 0, wind: 0.4, fog: 0.22, chill: 0 },
  flurries: { cloud: 0.84, snow: 0.22, wind: 0.5, fog: 0.32, chill: 1 },
  snow: { cloud: 0.94, snow: 0.62, wind: 0.8, fog: 0.55, chill: 2.5 },
  blizzard: { cloud: 1, snow: 1, wind: 1.45, fog: 1, chill: 5 },
  clearing: { cloud: 0.5, snow: 0.06, wind: 0.35, fog: 0.22, chill: 3 },
};

export interface ScheduledWeather {
  /** Game minutes since expedition start. */
  at: number;
  preset: WeatherPreset;
  /** Part of the storm's arrival: moved earlier by triggerStorm(). */
  storm?: boolean;
}

/** Game clock: minutes of in-game time per real second. */
export const GAME_MINUTES_PER_SECOND = 0.1;

/**
 * December daylight at about 62° N, near the winter solstice (minutes since
 * midnight): roughly five and a half hours of sun that never climbs more than
 * a few degrees above the horizon, with long twilights either side.
 */
export const SUNRISE = 10 * 60 + 10;
export const SUNSET = 15 * 60 + 45;
/** End of evening civil twilight (and length of the morning twilight). */
export const TWILIGHT = 65;
export const NIGHT = SUNSET + TWILIGHT;
/** Noon sun elevation at the solstice: 90° − 62° − 23.4° ≈ 4.6°. */
const NOON_ELEVATION = 0.08;
/** Game start: about two hours of daylight left. */
const START_TIME = 13 * 60 + 40;
/** When the overnight blizzard breaks (minutes since the first midnight). */
const STORM_BREAKS = 24 * 60 + 4 * 60 + 40;

/**
 * National Weather Service wind chill (2001 formula), in °F and mph:
 * WC = 35.74 + 0.6215 T − 35.75 V^0.16 + 0.4275 T V^0.16, defined for
 * T ≤ 50 °F and V ≥ 3 mph. Outside that range the air temperature is returned.
 */
export function windChillC(tempC: number, windKmh: number): number {
  const T = tempC * 1.8 + 32;
  const V = windKmh / 1.609344;
  if (T > 50 || V < 3) return tempC;
  const v = Math.pow(V, 0.16);
  const wc = 35.74 + 0.6215 * T - 35.75 * v + 0.4275 * T * v;
  return (wc - 32) / 1.8;
}

export interface Exposure {
  /** Air temperature, °C. */
  airC: number;
  /** Wind at head height, km/h. */
  windKmh: number;
  /** Wind chill, °C. */
  windChillC: number;
  /** Snowfall 0..1. */
  snow: number;
  /** 0 day … 1 night. */
  dark: number;
}

export class Environment {
  /** Minutes since midnight (keeps counting past 1440 overnight). */
  time = START_TIME;
  startTime = START_TIME;
  readonly w: WeatherState = { ...PRESETS.clear };
  private target: WeatherState = { ...PRESETS.clear };
  preset: WeatherPreset = 'clear';
  schedule: ScheduledWeather[] = [];
  /** Transition rate (fraction per second). */
  transitionRate = 0.03;
  windAngle = 0.6;
  private rng: Random;
  flash = 0;
  stormTriggered = false;
  /** Fresh snow cover 0..1 (rises while it snows). */
  snowCover = 0.82;

  // Scene objects driven by this environment
  readonly sun = new THREE.DirectionalLight(0xffffff, 2);
  readonly hemi = new THREE.HemisphereLight(0xb7c6d8, 0x8a96a6, 1);
  readonly fog = new THREE.FogExp2(0xc4ccd6, 0.004);
  readonly snowfall: Snowfall;
  shadowRange = 70;

  constructor(seed: number, private sky: Sky, private bus: EventBus, snowflakes = 12000) {
    this.rng = new Random(seed ^ 0xa5a5a5);
    this.sun.castShadow = true;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.04;
    this.snowfall = new Snowfall(snowflakes);
    this.reset(seed);
  }

  reset(seed: number) {
    this.rng = new Random(seed ^ 0xa5a5a5);
    this.time = this.startTime = START_TIME + this.rng.int(-10, 10);
    Object.assign(this.w, PRESETS.clear);
    this.setPreset('clear', true);
    this.stormTriggered = false;
    this.snowCover = 0.82;
    // Seeded schedule: a clear, cold arrival; the storm front clouds the sky over
    // within minutes, snows by minute ~45 at the latest, blows a blizzard through
    // the night, and clears before the late December dawn.
    const stormAt = 40 + this.rng.range(-3, 6);
    const abs = (clock: number) => clock - this.startTime;
    this.schedule = [
      { at: 7 + this.rng.range(0, 2), preset: 'overcast' },
      { at: 15 + this.rng.range(0, 3), preset: 'flurries' },
      { at: stormAt, preset: 'snow', storm: true },
      { at: stormAt + 9 + this.rng.range(0, 4), preset: 'blizzard', storm: true },
      { at: abs(STORM_BREAKS), preset: 'snow' },
      { at: abs(24 * 60 + 6 * 60 + 30), preset: 'flurries' },
      { at: abs(24 * 60 + 7 * 60 + 30), preset: 'clearing' },
      { at: abs(24 * 60 + 8 * 60 + 30), preset: 'clear' },
    ];
  }

  /** Plain data for a checkpoint: the clock, the (seeded, possibly shifted) schedule and the weather now. */
  snapshot() {
    return { time: this.time, startTime: this.startTime, schedule: this.schedule.map((s) => ({ ...s })), stormTriggered: this.stormTriggered, snowCover: this.snowCover, preset: this.preset, w: { ...this.w } };
  }

  restore(s: ReturnType<Environment['snapshot']>) {
    this.time = s.time;
    this.startTime = s.startTime;
    this.schedule = s.schedule.map((x) => ({ ...x }));
    this.stormTriggered = s.stormTriggered;
    this.snowCover = s.snowCover;
    this.setPreset(s.preset, true);
    Object.assign(this.w, s.w);
  }

  get elapsedMinutes() {
    return this.time - this.startTime;
  }

  /** Menu backdrop: a clear afternoon with a light breeze and a few drifting flakes. */
  setMenuAmbience() {
    this.setPreset('clear', true);
    this.target.snow = this.w.snow = 0.07;
    this.target.wind = this.w.wind = 0.42;
  }

  setPreset(p: WeatherPreset, immediate = false) {
    this.preset = p;
    this.target = { ...PRESETS[p] };
    if (immediate) Object.assign(this.w, this.target);
    this.bus.emit('weather:changed', { condition: p });
  }

  /** Mission trigger: bring the storm forward (on reaching the cabin). */
  triggerStorm() {
    if (this.stormTriggered) return;
    this.stormTriggered = true;
    const now = this.elapsedMinutes;
    const first = this.schedule.find((s) => s.storm);
    if (first && first.at > now + 1) {
      const shift = first.at - (now + 1);
      for (const s of this.schedule) if (s.storm) s.at -= shift;
    }
  }

  /** Advance the game clock (resting); the weather follows the schedule. */
  skip(minutes: number) {
    this.time += minutes;
    this.applySchedule();
    Object.assign(this.w, this.target);
    if (this.w.snow > 0.3 || minutes > 120) this.snowCover = 1;
  }

  private applySchedule() {
    const now = this.elapsedMinutes;
    let latest: ScheduledWeather | null = null;
    for (const s of this.schedule) if (s.at <= now) latest = s;
    if (latest && latest.preset !== this.preset) this.setPreset(latest.preset);
  }

  /** True while the storm is too strong for a helicopter to fly a rescue. */
  grounded(): boolean {
    return this.target.snow > 0.5 || this.target.wind > 0.9 || this.w.wind > 1.05;
  }

  /** Minutes (game time) until the storm is forecast to break, or 0. */
  minutesUntilStormBreaks(): number {
    return Math.max(0, STORM_BREAKS - this.time);
  }

  /** Human-readable conditions for decision context and the HUD. */
  condition(): string {
    const w = this.w;
    if (w.snow > 0.8 && w.wind > 1.0) return 'blizzard';
    if (w.snow > 0.45) return 'heavy snow';
    if (w.snow > 0.12) return 'light snow';
    if (w.cloud > 0.6) return 'overcast';
    if (w.cloud > 0.35) return 'partly cloudy';
    return 'clear';
  }

  clock(): string {
    const t = ((this.time % 1440) + 1440) % 1440;
    const h = Math.floor(t / 60);
    const m = Math.floor(t % 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  /** 0 = full daylight, 1 = night. */
  darkness(): number {
    const t = ((this.time % 1440) + 1440) % 1440;
    const overcast = this.w.cloud * 0.18 + this.w.snow * 0.12;
    if (t >= SUNRISE + 20 && t < SUNSET - 20) return clamp(overcast, 0, 1);
    if (t >= SUNSET - 20 && t < NIGHT) return lerp(overcast, 1, smoothstep(SUNSET - 20, NIGHT, t));
    if (t >= SUNRISE - TWILIGHT && t < SUNRISE + 20) return lerp(1, overcast, smoothstep(SUNRISE - TWILIGHT, SUNRISE + 20, t));
    return 1;
  }

  lightLevel(): 'day' | 'dusk' | 'dark' {
    const d = this.darkness();
    return d < 0.35 ? 'day' : d < 0.8 ? 'dusk' : 'dark';
  }

  /** Minutes until the end of twilight today (negative after dark). */
  minutesUntilDark(): number {
    const day = Math.floor(this.time / 1440) * 1440;
    const t = this.time - day;
    if (t < SUNRISE - TWILIGHT) return -(t + 1440 - NIGHT);
    return day + NIGHT - this.time;
  }

  sunDirection(out = new THREE.Vector3()): THREE.Vector3 {
    const t = ((this.time % 1440) + 1440) % 1440;
    const k = (t - SUNRISE) / (SUNSET - SUNRISE);
    // Subarctic December sun: it skims the southern horizon, under 5° at noon,
    // rising in the south-southeast and setting in the south-southwest.
    const kk = clamp(k, -0.25, 1.25);
    const elev = Math.sin(Math.PI * kk) * (NOON_ELEVATION + 0.02) - 0.02;
    const bearing = THREE.MathUtils.degToRad(140 + 80 * kk);
    return out.set(Math.sin(bearing) * Math.cos(elev), Math.sin(elev), -Math.cos(bearing) * Math.cos(elev)).normalize();
  }

  /** Air temperature (°C): about −20 in the afternoon, colder at night and in the storm. */
  airTemperature(): number {
    const t = ((this.time % 1440) + 1440) % 1440;
    // Coldest in the early morning, warmest in the early afternoon (a small swing: the sun is weak).
    const daily = Math.cos(((t - 14 * 60) / 1440) * Math.PI * 2); // 1 at 14:00, −1 at 02:00
    const clearNight = this.darkness() * (1 - this.w.cloud) * 5; // radiative cooling under clear skies
    return -22 + daily * 2.5 - this.w.chill - clearNight;
  }

  windKmh(): number {
    return this.w.wind * 40;
  }

  exposure(): Exposure {
    const airC = this.airTemperature();
    const windKmh = this.windKmh();
    return { airC, windKmh, windChillC: windChillC(airC, windKmh), snow: this.w.snow, dark: this.darkness() };
  }

  update(dt: number, gameRunning: boolean, camPos: THREE.Vector3) {
    if (gameRunning) {
      this.time += dt * GAME_MINUTES_PER_SECOND;
      this.applySchedule();
    }
    const k = 1 - Math.exp(-dt * this.transitionRate * 3);
    const w = this.w;
    const t = this.target;
    w.cloud = lerp(w.cloud, t.cloud, k);
    w.snow = lerp(w.snow, t.snow, k * 1.2);
    w.wind = lerp(w.wind, t.wind, k);
    w.fog = lerp(w.fog, t.fog, k * 0.8);
    w.chill = lerp(w.chill, t.chill, k * 0.5);
    this.windAngle += dt * 0.008;
    // Gusts: stronger and more irregular in the blizzard.
    const tt = shared.uTime.value;
    const gust = 0.82 + 0.18 * Math.sin(tt * 0.21) + w.wind * 0.12 * Math.sin(tt * 1.3) * Math.sin(tt * 0.47);
    shared.uWind.value.set(Math.cos(this.windAngle), Math.sin(this.windAngle)).multiplyScalar(w.wind * gust);
    this.snowCover = clamp(this.snowCover + dt * w.snow * 0.004, 0.82, 1);
    shared.uSnow.value = this.snowCover;
    shared.uWetness.value = 0.08;
    shared.uFlash.value = 0;

    this.applyLighting(camPos);
    this.snowfall.update(dt, camPos, w.snow, shared.uWind.value, this.hemi.color, this.hemi.intensity);
  }

  private applyLighting(cam: THREE.Vector3) {
    const w = this.w;
    const sunDir = this.sunDirection(_v);
    const dark = this.darkness();
    const elev = sunDir.y;
    // The subarctic winter sun never climbs out of the warm band near the horizon.
    const golden = smoothstep(0.16, 0.0, elev) * (1 - w.cloud * 0.75);
    const sunCol = _c.setRGB(1, 0.94, 0.88).lerp(_c2.setRGB(1, 0.64, 0.44), golden);
    const sunI = Math.max(0, smoothstep(-0.02, 0.06, elev)) * (3.2 * (1 - w.cloud * 0.8) * (1 - w.snow * 0.5));
    this.sun.color.copy(sunCol);
    this.sun.intensity = sunI;
    const dir = elev > 0.02 ? sunDir : _v2.set(0.2, 0.6, 0.3).normalize();
    this.sun.position.copy(cam).addScaledVector(dir, 150);
    this.sun.target.position.copy(cam);
    this.sun.target.updateMatrixWorld();
    const cam2 = this.sun.shadow.camera;
    const r = this.shadowRange;
    if (cam2.right !== r) {
      cam2.left = -r;
      cam2.right = r;
      cam2.top = r;
      cam2.bottom = -r;
      cam2.near = 10;
      cam2.far = 400;
      cam2.updateProjectionMatrix();
    }
    // Sky
    const dayBright = 1 - dark;
    const zenith = _c.setRGB(0.09, 0.2, 0.5).lerp(_c2.setRGB(0.6, 0.64, 0.7), smoothstep(0.1, 0.8, w.cloud));
    zenith.multiplyScalar(0.05 + 0.95 * dayBright).lerp(_c3.setRGB(0.012, 0.022, 0.05), dark * 0.88);
    const horizon = _c4.setRGB(0.6, 0.7, 0.84).lerp(_c2.setRGB(0.74, 0.77, 0.8), smoothstep(0.1, 0.8, w.cloud));
    horizon.lerp(_c3.setRGB(0.96, 0.7, 0.58), golden * 0.6);
    horizon.multiplyScalar(0.05 + 0.95 * dayBright);
    horizon.lerp(_c3.setRGB(0.03, 0.05, 0.1), dark * 0.82);
    const stormDim = 1 - w.snow * 0.22;
    zenith.multiplyScalar(stormDim);
    horizon.multiplyScalar(stormDim);
    const U = this.sky.uniforms;
    U.uSunDir.value.copy(sunDir);
    U.uZenith.value.copy(zenith);
    U.uHorizon.value.copy(horizon);
    U.uSunColor.value.copy(sunCol).multiplyScalar(dayBright);
    U.uCloudCover.value = w.cloud;
    U.uCloudDark.value = clamp(w.snow * 0.55, 0, 1);
    U.uNight.value = dark;
    // Northern lights on dark, clear nights.
    const aurora = smoothstep(0.72, 0.95, dark) * (1 - smoothstep(0.3, 0.6, w.cloud));
    U.uAurora.value = aurora;
    // Ambient: snow bounces a lot of light back up, so the ground color is bright.
    this.hemi.color.copy(horizon).lerp(zenith, 0.4).multiplyScalar(1.2);
    this.hemi.groundColor.setRGB(0.6, 0.65, 0.72).multiplyScalar(0.12 + 0.88 * dayBright);
    this.hemi.intensity = (0.8 + w.cloud * 0.55) * stormDim + 0.06;
    // Night: snow under a dark sky still reads faintly blue.
    if (dark > 0.6) {
      this.hemi.color.lerp(_c3.setRGB(0.16, 0.22, 0.38), (dark - 0.6) * 2.5);
      this.hemi.groundColor.lerp(_c3.setRGB(0.1, 0.13, 0.2), (dark - 0.6) * 2.5);
      this.hemi.intensity = Math.max(this.hemi.intensity, 0.3);
      // Under the aurora the snow picks up a faint green cast.
      this.hemi.color.lerp(_c3.setRGB(0.2, 0.42, 0.34), aurora * 0.35);
    }
    // Fog: dry subarctic air is very clear, so long views on calm days; whiteout
    // in the blizzard; deep blue at night.
    this.fog.color.copy(horizon).lerp(_c3.setRGB(0.82, 0.86, 0.9).multiplyScalar(0.06 + 0.94 * dayBright), w.snow * 0.6);
    this.fog.density = 0.0008 + w.fog * 0.011 + w.snow * w.snow * 0.03;
    U.uFogColor.value.copy(this.fog.color);
    U.uSkyFog.value = clamp(w.snow * 1.1 + w.fog * 0.15, 0, 1);
  }
}

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _c = new THREE.Color();
const _c2 = new THREE.Color();
const _c3 = new THREE.Color();
const _c4 = new THREE.Color();

/**
 * GPU snowfall wrapped around the camera. Flakes drift with the wind and
 * tumble; in strong wind they streak sideways (the blizzard look).
 */
export class Snowfall {
  readonly mesh: THREE.Mesh;
  private uniforms = {
    uTime: { value: 0 },
    uCam: { value: new THREE.Vector3() },
    uIntensity: { value: 0 },
    uWindV: { value: new THREE.Vector2() },
    uDrift: { value: new THREE.Vector2() },
    uFall: { value: 0 },
    uTint: { value: new THREE.Color(1, 1, 1) },
  };

  constructor(count = 12000) {
    const geo = new THREE.BufferGeometry();
    const offsets = new Float32Array(count * 4 * 3);
    const corner = new Float32Array(count * 4 * 2);
    const seed = new Float32Array(count * 4);
    const idx = new Uint32Array(count * 6);
    const r = new Random(99);
    for (let i = 0; i < count; i++) {
      const ox = r.range(-20, 20);
      const oy = r.range(-8, 14);
      const oz = r.range(-20, 20);
      const s = r.next();
      for (let k = 0; k < 4; k++) {
        offsets.set([ox, oy, oz], (i * 4 + k) * 3);
        corner.set([k % 2, Math.floor(k / 2)], (i * 4 + k) * 2);
        seed[i * 4 + k] = s;
      }
      const b = i * 4;
      idx.set([b, b + 1, b + 2, b + 1, b + 3, b + 2], i * 6);
    }
    geo.setAttribute('position', new THREE.BufferAttribute(offsets, 3));
    geo.setAttribute('corner', new THREE.BufferAttribute(corner, 2));
    geo.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      vertexShader: /* glsl */ `
        attribute vec2 corner; attribute float seed;
        uniform vec3 uCam; uniform float uFall; uniform vec2 uWindV; uniform vec2 uDrift; uniform float uIntensity; uniform float uTime;
        varying float vA; varying vec2 vC;
        void main() {
          vec3 box = vec3(40.0, 22.0, 40.0);
          vec3 p = position;
          float sp = 0.75 + seed * 0.5;
          p.y -= uFall * sp;
          // accumulated horizontal drift plus per-flake tumbling
          p.xz += uDrift * (0.8 + seed * 0.4);
          float ph = seed * 61.0;
          p.x += sin(uTime * (0.9 + seed) + ph) * 0.35;
          p.z += cos(uTime * (0.7 + seed * 0.8) + ph * 1.3) * 0.35;
          vec3 rel = mod(p - uCam + box * 0.5, box) - box * 0.5;
          vec3 wp = uCam + rel;
          // velocity direction: falls ~1 m/s, carried by the wind
          vec3 vel = vec3(uWindV.x, -1.0 * sp, uWindV.y);
          float speed = length(vel);
          vec3 vdir = vel / speed;
          vec3 toCam = normalize(uCam - wp);
          vec3 side = normalize(cross(vdir, toCam));
          vec3 up = normalize(cross(toCam, side));
          float size = 0.014 + seed * 0.018;
          float streak = clamp(speed * 0.022, 0.0, 0.16);
          wp += side * (corner.x - 0.5) * size * 2.0;
          wp += mix(up * (corner.y - 0.5) * size * 2.0, -vdir * (corner.y - 0.5) * (size * 2.0 + streak), clamp(streak * 8.0, 0.0, 1.0));
          float d = length(rel);
          vA = smoothstep(20.0, 5.0, d) * smoothstep(0.35, 1.2, d) * step(seed, uIntensity * 0.97 + 0.03) * min(1.0, uIntensity * 4.0);
          vC = corner;
          gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uTint;
        varying float vA; varying vec2 vC;
        void main() {
          vec2 q = vC - 0.5;
          float a = vA * smoothstep(0.5, 0.15, length(q));
          if (a < 0.01) discard;
          gl_FragColor = vec4(uTint, a * 0.85);
          #include <colorspace_fragment>
        }`,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
  }

  update(dt: number, cam: THREE.Vector3, intensity: number, wind: THREE.Vector2, sky: THREE.Color, skyI: number) {
    const u = this.uniforms;
    u.uTime.value += dt;
    u.uFall.value += dt * 1.1;
    u.uWindV.value.copy(wind).multiplyScalar(7);
    u.uDrift.value.addScaledVector(u.uWindV.value, dt);
    // Keep drift and fall bounded (the shader wraps positions anyway) to preserve float precision.
    if (Math.abs(u.uDrift.value.x) > 40000) u.uDrift.value.x %= 40;
    if (Math.abs(u.uDrift.value.y) > 40000) u.uDrift.value.y %= 40;
    if (u.uFall.value > 22000) u.uFall.value %= 22;
    u.uCam.value.copy(cam);
    u.uIntensity.value = intensity;
    // Flakes take the color of the ambient light so they do not glow at night.
    u.uTint.value.copy(sky).multiplyScalar(Math.min(1.6, skyI * 1.25)).addScalar(0.04);
    this.mesh.visible = intensity > 0.01;
  }
}
