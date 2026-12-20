/** Player-adjustable settings with graphics presets, persisted locally. */

export type Preset = 'low' | 'medium' | 'high' | 'ultra';

export interface GraphicsSettings {
  preset: Preset;
  resolutionScale: number; // 0.5 – 1.0 of devicePixelRatio-capped size
  shadowQuality: 0 | 1 | 2 | 3; // off / 1024 / 2048 / 4096
  renderDistance: number; // meters
  vegetationDensity: number; // 0.4 – 1.2
  postProcessing: boolean;
  antialias: boolean;
}

export interface Settings {
  graphics: GraphicsSettings;
  mouseSensitivity: number; // 0.2 – 3
  invertY: boolean;
  fov: number; // 60 – 95
  /** Field of view of the first-person hands, independent of the world's. */
  viewmodelFov: number; // 45 – 75
  reducedMotion: boolean;
  headBob: number; // 0 – 1
  subtitles: boolean;
  volumeMaster: number;
  volumeAmbience: number;
  volumeEffects: number;
  volumeMusic: number;
  showFps: boolean;
}

export const PRESETS: Record<Preset, Omit<GraphicsSettings, 'preset'>> = {
  low: { resolutionScale: 0.7, shadowQuality: 0, renderDistance: 180, vegetationDensity: 0.45, postProcessing: false, antialias: false },
  medium: { resolutionScale: 0.85, shadowQuality: 1, renderDistance: 260, vegetationDensity: 0.7, postProcessing: true, antialias: false },
  high: { resolutionScale: 1, shadowQuality: 2, renderDistance: 340, vegetationDensity: 0.9, postProcessing: true, antialias: true },
  ultra: { resolutionScale: 1, shadowQuality: 3, renderDistance: 520, vegetationDensity: 1.25, postProcessing: true, antialias: true },
};

const KEY = 'bz.settings.v1';

export function defaultSettings(): Settings {
  return {
    graphics: { preset: 'high', ...PRESETS.high },
    mouseSensitivity: 1,
    invertY: false,
    fov: 72,
    viewmodelFov: 58,
    reducedMotion: false,
    headBob: 0.6,
    subtitles: true,
    volumeMaster: 0.8,
    volumeAmbience: 0.8,
    volumeEffects: 0.9,
    volumeMusic: 0.5,
    showFps: false,
  };
}

export function loadSettings(): Settings {
  const base = defaultSettings();
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) {
      // First visit: pick a preset this machine can likely run smoothly.
      applyPreset(base, detectPreset());
      return base;
    }
    const parsed = JSON.parse(raw) as Partial<Settings>;
    return { ...base, ...parsed, graphics: { ...base.graphics, ...(parsed.graphics ?? {}) } };
  } catch {
    return base;
  }
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage unavailable — settings remain for this session only */
  }
}

export function applyPreset(s: Settings, preset: Preset): void {
  s.graphics = { preset, ...PRESETS[preset] };
}

/**
 * Conservative first-run guess from the GPU name and CPU/memory hints.
 * Software renderers and low-power integrated GPUs (typical of Chromebooks)
 * start on Low; other integrated GPUs on Medium; Apple silicon and discrete
 * GPUs on High; high-end GPUs (Apple Pro/Max/Ultra chips, recent GeForce RTX
 * and Radeon RX cards) on Ultra. Players can change it any time in Settings.
 */
export function detectPreset(): Preset {
  try {
    const nav = navigator as Navigator & { deviceMemory?: number };
    const cores = nav.hardwareConcurrency ?? 4;
    const mem = nav.deviceMemory ?? 8;
    const canvas = document.createElement('canvas');
    const gl = (canvas.getContext('webgl2') ?? canvas.getContext('webgl')) as WebGLRenderingContext | null;
    if (!gl) return 'low';
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)).toLowerCase();
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    if (/swiftshader|llvmpipe|software|basic render/.test(name)) return 'low';
    if (cores <= 4 || mem <= 4) return /nvidia|geforce|radeon rx|apple m/.test(name) ? 'medium' : 'low';
    if (/mali|adreno|powervr|videocore|uhd graphics [56]|hd graphics/.test(name)) return 'low';
    if (/intel|iris|uhd|radeon\(tm\) graphics|vega/.test(name)) return 'medium';
    if (cores >= 8 && /apple m\d+ (pro|max|ultra)|rtx [2-9]0[6-9]0|rtx [2-9]0[6-9]0 ti|rtx a[4-6]000|radeon rx [6-9][7-9]\d\d/.test(name)) return 'ultra';
    if (/apple|nvidia|geforce|rtx|radeon/.test(name)) return 'high';
    return 'medium';
  } catch {
    return 'medium';
  }
}
