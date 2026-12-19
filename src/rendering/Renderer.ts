/**
 * Renderer setup: WebGL2, physically based lighting, ACES tone mapping,
 * soft shadows, restrained post-processing (subtle bloom, color grade,
 * vignette, grain) and a sky-derived image-based lighting environment.
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { Pass } from 'three/addons/postprocessing/Pass.js';
import { FXAAShader } from 'three/addons/shaders/FXAAShader.js';
import type { GraphicsSettings } from '../core/Settings';

const GradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uVignette: { value: 0.32 },
    uCold: { value: 0 },
    uDamage: { value: 0 },
    uFade: { value: 0 },
    uGrain: { value: 0.035 },
    uSaturation: { value: 0.92 },
    uLowHealth: { value: 0 },
    uFrost: { value: 0 },
  },
  vertexShader: /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse; uniform float uTime; uniform float uVignette; uniform float uCold;
    uniform float uDamage; uniform float uFade; uniform float uGrain; uniform float uSaturation; uniform float uLowHealth; uniform float uFrost;
    varying vec2 vUv;
    float rand(vec2 co){ return fract(sin(dot(co, vec2(12.9898,78.233))) * 43758.5453); }
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      float l = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
      float sat = uSaturation - uCold * 0.35 - uLowHealth * 0.4;
      c.rgb = mix(vec3(l), c.rgb, sat);
      // gentle split-tone: cool shadows, warm highlights
      c.rgb += (vec3(-0.012, 0.0, 0.018) * (1.0 - l) + vec3(0.012, 0.006, -0.01) * l);
      c.rgb = mix(c.rgb, c.rgb * vec3(0.86, 0.95, 1.12), uCold * 0.5);
      vec2 d = vUv - 0.5;
      float v = smoothstep(0.85, 0.2, length(d) * (1.0 + uLowHealth * 0.6));
      c.rgb *= mix(1.0, v, uVignette + uLowHealth * 0.3);
      c.rgb = mix(c.rgb, vec3(0.35, 0.02, 0.0), uDamage * smoothstep(0.2, 0.75, length(d)) * 0.6);
      // Frost creeping in from the edges when you are very cold (crystalline, not a flat fog)
      if (uFrost > 0.001) {
        vec2 fc = floor(vUv * vec2(160.0, 90.0));
        float cr = rand(fc) * 0.6 + rand(floor(vUv * vec2(48.0, 27.0))) * 0.4;
        float edge = smoothstep(0.62 - uFrost * 0.3, 0.95, length(d * vec2(1.0, 1.25)) + (cr - 0.5) * 0.18);
        c.rgb = mix(c.rgb, vec3(0.78, 0.85, 0.94) * (0.75 + 0.35 * cr), edge * uFrost * 0.85);
      }
      c.rgb += (rand(vUv * 731.0 + fract(uTime)) - 0.5) * uGrain;
      c.rgb *= 1.0 - uFade;
      gl_FragColor = c;
    }`,
};

/**
 * Most physical pixels each preset renders (window size × pixel ratio). A
 * Retina/HiDPI window at full device resolution is 4× the pixels of a standard
 * one; past these budgets the frame is rendered smaller and scaled up, which
 * costs little sharpness on such screens and halves the GPU load on High.
 */
const PIXEL_BUDGET: Record<string, number> = { low: 1.6e6, medium: 2.4e6, high: 3.2e6, ultra: 4.6e6 };
/** Lowest dynamic resolution factor (of the budgeted resolution). */
const DYN_MIN = 0.72;

/**
 * Upscale to the display with contrast-adaptive sharpening (after AMD's CAS):
 * the scene renders at the internal resolution, this pass writes the native
 * one. Neighbours are read one internal texel away, so the bilinear upscale
 * gets its edge contrast back without halos.
 */
const SharpenShader = {
  uniforms: { tDiffuse: { value: null }, texel: { value: new THREE.Vector2(1 / 1024, 1 / 1024) }, sharp: { value: 0.5 } },
  vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform vec2 texel; uniform float sharp; varying vec2 vUv;
    void main() {
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      vec3 n = texture2D(tDiffuse, vUv + vec2(0.0, texel.y)).rgb;
      vec3 s = texture2D(tDiffuse, vUv - vec2(0.0, texel.y)).rgb;
      vec3 e = texture2D(tDiffuse, vUv + vec2(texel.x, 0.0)).rgb;
      vec3 w = texture2D(tDiffuse, vUv - vec2(texel.x, 0.0)).rgb;
      vec3 mn = min(c, min(min(n, s), min(e, w)));
      vec3 mx = max(c, max(max(n, s), max(e, w)));
      vec3 amp = sqrt(clamp(min(mn, 1.0 - mx) / max(mx, vec3(1e-4)), 0.0, 1.0));
      vec3 wgt = amp * (-1.0 / mix(8.0, 4.5, sharp));
      gl_FragColor = vec4(clamp((c + (n + s + e + w) * wgt) / (1.0 + 4.0 * wgt), 0.0, 1.0), 1.0);
    }`,
};

/** A viewmodel (first-person hands): scene, camera and whether anything is visible. */
export interface Viewmodel {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  readonly drawn: boolean;
}

/** Draws the viewmodel over the world into the same buffer, after clearing depth. */
class ViewmodelPass extends Pass {
  constructor(private vm: Viewmodel) {
    super();
    this.needsSwap = false;
  }

  render(renderer: THREE.WebGLRenderer, _write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget) {
    if (!this.vm.drawn) return;
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(this.renderToScreen ? null : read);
    renderer.clearDepth();
    renderer.render(this.vm.scene, this.vm.camera);
    renderer.autoClear = auto;
  }
}

export class Renderer {
  readonly renderer: THREE.WebGLRenderer;
  /** Dynamic resolution factor 0.55–1, lowered while frames run slow (see adapt()). */
  private dyn = 1;
  private dynCap = 1;
  private dynCapUntil = 0;
  private ftSum = 0;
  private ftN = 0;
  private calm = 0;
  private cpuSum = 0;
  private ftMin = 1e9;
  private fastDisplay = false;
  private warmUntil = -1;
  composer!: EffectComposer;
  private renderPass!: RenderPass;
  private viewmodel: Viewmodel | null = null;
  private bloom!: UnrealBloomPass;
  /** FXAA when MSAA is off (high-density screens): smooths foliage cut-outs and thin twigs. */
  private fxaa: ShaderPass | null = null;
  /** Final upscale-and-sharpen pass (post-processing on). */
  private sharpen: ShaderPass | null = null;
  readonly grade: ShaderPass;
  private pmrem: THREE.PMREMGenerator;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private settings!: GraphicsSettings;
  usePost = true;

  constructor(readonly canvas: HTMLCanvasElement, private scene: THREE.Scene, private camera: THREE.PerspectiveCamera) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.pmrem = new THREE.PMREMGenerator(this.renderer);
    this.grade = new ShaderPass(GradeShader);
  }

  get maxAnisotropy() {
    return this.renderer.capabilities.getMaxAnisotropy();
  }

  /** Pixel ratio the settings ask for: the display's, times the resolution scale. */
  private wantPixelRatio(): number {
    return Math.min(window.devicePixelRatio, 2) * this.settings.resolutionScale;
  }

  /** Starting pixel ratio: what the settings ask for, capped to the preset's pixel budget. */
  private basePixelRatio(): number {
    const s = this.settings;
    const css = Math.max(1, window.innerWidth * window.innerHeight);
    const cap = Math.sqrt((PIXEL_BUDGET[s.preset] ?? PIXEL_BUDGET.high) / css);
    return Math.max(0.5, Math.min(this.wantPixelRatio(), cap));
  }

  /** How far above the budget dynamic resolution may climb (High and Ultra: up to what the settings ask for). */
  private dynMax(): number {
    const p = this.settings.preset;
    if (p !== 'high' && p !== 'ultra') return 1;
    return Math.max(1, this.wantPixelRatio() / this.basePixelRatio());
  }

  /** Internal (scene) pixel ratio. */
  private internalPixelRatio(): number {
    return Math.min(this.wantPixelRatio(), this.basePixelRatio() * this.dyn);
  }

  private applyPixelRatio() {
    const pr = this.internalPixelRatio();
    // With post-processing the canvas stays at display resolution and the last pass upscales and sharpens.
    this.renderer.setPixelRatio(this.usePost ? Math.max(pr, Math.min(window.devicePixelRatio, 2)) : pr);
    this.composer?.setPixelRatio(pr);
    this.updateFxaa();
  }

  /** Current render resolution as a percentage of the window's device resolution. */
  get resolutionPct(): number {
    return Math.round((this.internalPixelRatio() / Math.min(window.devicePixelRatio, 2)) * 100);
  }

  /**
   * Dynamic resolution. Fed the real interval of every frame: when frames
   * average over 18 ms for 1.5 s (a 60 Hz display is dropping frames), the render
   * resolution drops a step; after 6 s at a steady frame rate it climbs back, but not straight back to
   * a level that was too slow in the last 30 s. Sharpness gives way before
   * smoothness, on any machine.
   */
  adapt(frameSeconds: number, now: number, cpuMs = 0) {
    if (frameSeconds > 0.25 || document.hidden) return; // load hitches, tab switches
    // Let shaders compile and textures upload before judging the frame rate.
    if (this.warmUntil < 0) this.warmUntil = now + 10;
    if (now < this.warmUntil) return;
    this.ftSum += frameSeconds;
    this.cpuSum += cpuMs;
    this.ftMin = Math.min(this.ftMin, frameSeconds * 1000);
    this.ftN++;
    if (this.ftSum < 1.5) return;
    const avgMs = (this.ftSum / this.ftN) * 1000;
    const cpu = this.cpuSum / this.ftN;
    // A display faster than 60 Hz shows real headroom in the frame interval; a 60 Hz one hides it.
    if (this.ftMin < 12) this.fastDisplay = true;
    this.ftSum = 0;
    this.cpuSum = 0;
    this.ftMin = 1e9;
    this.ftN = 0;
    // If the main thread alone takes most of the frame, fewer pixels would not help: keep the sharpness.
    const gpuBound = cpu < avgMs * 0.6;
    if (avgMs > 18 && this.dyn > DYN_MIN && gpuBound) {
      this.dynCap = this.dyn;
      // Remember a level that was too slow for a while, so probing upward does not stutter every few seconds.
      this.dynCapUntil = now + (this.dyn > 1 ? 120 : 30);
      this.dyn = Math.max(DYN_MIN, this.dyn * 0.85);
      this.calm = 0;
      this.applyPixelRatio();
    } else if ((this.dyn < 1 ? avgMs < 17.8 : this.fastDisplay ? avgMs < 12 : avgMs < 17.6) && this.dyn < this.dynMax()) {
      this.calm += 1.5;
      if (this.calm < 6) return;
      this.calm = 0;
      const limit = now < this.dynCapUntil ? this.dynCap * 0.95 : this.dynMax();
      const next = Math.min(this.dynMax(), limit, this.dyn * (this.dyn < 1 ? 1.12 : 1.07));
      if (next > this.dyn + 0.01) {
        this.dyn = next;
        this.applyPixelRatio();
      }
    } else if (avgMs > 18) this.calm = 0;
  }

  /** Test hook: dynamic resolution state. */
  get dynState() {
    return { dyn: +this.dyn.toFixed(2), max: +this.dynMax().toFixed(2), fast: this.fastDisplay, capUntil: this.dynCapUntil };
  }

  apply(settings: GraphicsSettings, sun: THREE.DirectionalLight) {
    this.settings = settings;
    this.dyn = 1;
    this.warmUntil = -1;
    this.usePost = settings.postProcessing;
    this.renderer.setPixelRatio(this.basePixelRatio());
    const shadowSizes = [0, 1024, 2048, 4096];
    const size = shadowSizes[settings.shadowQuality];
    sun.castShadow = size > 0;
    this.renderer.shadowMap.enabled = size > 0;
    if (size > 0 && sun.shadow.mapSize.x !== size) {
      sun.shadow.mapSize.set(size, size);
      sun.shadow.map?.dispose();
      sun.shadow.map = null as unknown as THREE.WebGLRenderTarget;
    }
    this.usePost = settings.postProcessing;
    this.buildComposer();
    this.resize();
  }

  private buildComposer() {
    this.composer?.dispose();
    // 4× MSAA on the HDR target is costly; on high-density screens the extra
    // pixels already smooth edges, so it is only used near 1:1 pixel ratios.
    const samples = this.settings.antialias && this.basePixelRatio() <= 1.25 ? 4 : 0;
    const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples });
    this.composer = new EffectComposer(this.renderer, rt);
    this.renderPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(this.renderPass);
    if (this.viewmodel) this.composer.addPass(new ViewmodelPass(this.viewmodel));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.18, 0.5, 0.92);
    this.bloom.enabled = this.settings.preset === 'high' || this.settings.preset === 'ultra';
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.composer.addPass(this.grade);
    this.fxaa = null;
    if (this.settings.antialias && samples === 0) {
      this.fxaa = new ShaderPass(FXAAShader);
      this.composer.addPass(this.fxaa);
    }
    this.sharpen = new ShaderPass(SharpenShader);
    this.composer.addPass(this.sharpen);
    this.updateFxaa();
  }

  private updateFxaa() {
    const pr = this.internalPixelRatio();
    const tx = 1 / (window.innerWidth * pr);
    const ty = 1 / (window.innerHeight * pr);
    if (this.fxaa) (this.fxaa.material.uniforms.resolution.value as THREE.Vector2).set(tx, ty);
    if (this.sharpen) {
      (this.sharpen.material.uniforms.texel.value as THREE.Vector2).set(tx, ty);
      // Sharpen more the further below display resolution the scene is rendered.
      const k = pr / Math.min(window.devicePixelRatio, 2);
      this.sharpen.material.uniforms.sharp.value = Math.max(0.15, Math.min(0.75, (1 - k) * 1.6 + 0.15));
    }
  }

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (this.settings) {
      const pr = this.internalPixelRatio();
      this.renderer.setPixelRatio(this.usePost ? Math.max(pr, Math.min(window.devicePixelRatio, 2)) : pr);
      this.composer?.setPixelRatio(pr);
    }
    this.renderer.setSize(w, h, false);
    this.composer?.setSize(w, h);
    this.updateFxaa();
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.viewmodel) {
      this.viewmodel.camera.aspect = w / h;
      this.viewmodel.camera.updateProjectionMatrix();
    }
  }

  /** First-person hands, drawn after the world with their own camera. */
  setViewmodel(vm: Viewmodel) {
    this.viewmodel = vm;
    if (this.settings) {
      this.buildComposer();
      this.resize();
    }
  }

  /** Re-renders the image-based lighting environment from a sky-only scene. */
  updateEnvironment(skyScene: THREE.Scene) {
    const rt = this.pmrem.fromScene(skyScene, 0.04, 1, 1000);
    this.envRT?.dispose();
    this.envRT = rt;
    this.scene.environment = rt.texture;
  }

  render(time: number) {
    this.grade.uniforms.uTime.value = time;
    if (this.usePost) this.composer.render();
    else {
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.render(this.scene, this.camera);
      const vm = this.viewmodel;
      if (vm?.drawn) {
        this.renderer.autoClear = false;
        this.renderer.clearDepth();
        this.renderer.render(vm.scene, vm.camera);
        this.renderer.autoClear = true;
      }
    }
  }
}
