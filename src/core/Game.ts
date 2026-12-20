/**
 * Game orchestrator: owns every system, runs the main loop and the state
 * machine (menu → intro → playing ⇄ paused/modal → ending → report).
 */
import { Hands } from '../player/Hands';
import * as THREE from 'three';
import { EventBus } from './EventBus';
import { Assets } from './Assets';
import { loadSettings, saveSettings, PRESETS, type Settings } from './Settings';
import { Random, makeSeed } from './Random';
import { Renderer } from '../rendering/Renderer';
import { shared, snowAll, MAX_SHELTERS } from '../rendering/Shared';
import { Breath } from '../rendering/Breath';
import { World } from '../world/World';
import { Sky } from '../world/Sky';
import { Helicopter } from '../world/Helicopter';
import { Environment } from '../environment/Environment';
import { Input } from '../player/Input';
import { Player } from '../player/Player';
import { Inventory } from '../inventory/Inventory';
import { Survival } from '../survival/Survival';
import { DecisionEngine, overallScore } from '../decisions/DecisionEngine';
import type { DecisionContext } from '../decisions/types';
import { Interactions } from '../interactions/Interactions';
import { AudioEngine } from '../audio/AudioEngine';
import { Hud, HOTBAR_SLOTS, type HotbarItem } from '../ui/Hud';
import { ITEMS } from '../inventory/Items';
import { Screens } from '../ui/Screens';
import { Modals } from '../ui/Modals';
import { MapRenderer, type RoutePoint } from '../ui/MapRenderer';
import { buildReport, saveReport, loadReports, type ExpeditionReport } from '../ui/Report';
import { createExpedition, getExpedition, findBySeed, touchExpedition, recordAttempt, loadExpeditions, migrateSeeds, renameExpedition, deleteExpedition, nameProblem, type Expedition } from './Expeditions';
import { saveCheckpoint, loadCheckpoint, clearCheckpoint, describeCheckpoint, type Checkpoint } from './Checkpoint';
import { Mission, OBJECTIVES, OBJECTIVE_PATHS } from '../missions/Mission';
import { LANDMARKS, landmark, trailDistance } from '../world/Layout';
import { approachPath, HELI_CLEAR_MARGIN, HELI_CLEAR_RADIUS } from '../world/Airspace';
import type { MissionOutcome } from './events';
import { MAG_SIZE } from '../missions/Hunting';

type State = 'loading' | 'menu' | 'intro' | 'playing' | 'paused' | 'modal' | 'ending' | 'report';

const MENU_SEED = 0x5eed2026;

export class Game {
  readonly bus = new EventBus();
  readonly assets = new Assets();
  settings: Settings = loadSettings();
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(72, innerWidth / innerHeight, 0.1, 14000);
  renderer!: Renderer;
  world!: World;
  sky!: Sky;
  env!: Environment;
  heli!: Helicopter;
  readonly input: Input;
  player!: Player;
  readonly inventory: Inventory;
  readonly survival = new Survival();
  decisions!: DecisionEngine;
  readonly interactions = new Interactions();
  readonly audio = new AudioEngine();
  hud!: Hud;
  screens!: Screens;
  modals!: Modals;
  mapRenderer!: MapRenderer;
  mission: Mission | null = null;
  state: State = 'loading';
  seed = MENU_SEED;
  /** The named expedition being played (null for unnamed test runs). */
  expedition: Expedition | null = null;
  /** Automated tests: the seed a new expedition gets (only while testMode is on). */
  testSeed: number | null = null;
  private bakeCheck = 30;
  /** Seconds of active expedition time (excludes pause). */
  realSeconds = 0;
  sheltered = false;
  /** Name of the building the player is inside ('cabin', 'shed', 'hut'), or ''. */
  shelterName = '';
  nearStove = false;
  /** First-person hands and forearms. */
  hands!: Hands;
  /** Walking in deep snow off the packed trail. */
  deepSnow = false;
  private breath = new Breath();
  /** Main-thread time of the last frame (ms): tells a CPU-bound frame from a GPU-bound one. */
  private lastCpuMs = 0;
  windBoost = 0;
  private flashlight!: THREE.SpotLight;
  private skyScene = new THREE.Scene();
  private envTimer = 0;
  private lastPreset = '';
  private route: RoutePoint[] = [];
  private routeTimer = 0;
  private consumed = new Map<string, number>();
  private clock = new THREE.Timer();
  /** Automated tests: don't auto-pause when pointer lock is unavailable. */
  testMode = false;
  private fpsFrames = 0;
  private fpsTime = 0;
  private fpsText = '';
  private introT = 0;
  private outroT = 0;
  private outcome: { outcome: MissionOutcome; cause: string } | null = null;
  private compassUp = false;
  private intentionalUnlock = false;
  private flare: { light: THREE.PointLight; mesh: THREE.Mesh; t: number } | null = null;
  private wash: RotorWash;
  private damageFlash = 0;
  private reportEl: HTMLElement | null = null;
  private gameStartClock = '';
  private gameStartTime = 0;

  constructor(private canvas: HTMLCanvasElement, private uiRoot: HTMLElement) {
    this.input = new Input(canvas);
    this.inventory = new Inventory(this.bus);
    this.wash = new RotorWash();
    (window as any).__LT__ = this; // debug / automated-test hook (no secrets, read-only use)
    (window as any).__THREE__ = THREE;
  }

  /* ================================================================ Boot */
  async init() {
    this.screens = new Screens(this.uiRoot, this.settings);
    this.hud = new Hud(this.uiRoot);
    this.modals = new Modals(this.uiRoot);
    this.hud.subtitles = this.settings.subtitles;
    this.wireUI();

    this.renderer = new Renderer(this.canvas, this.scene, this.camera);
    this.assets.maxAnisotropy = Math.min(8, this.renderer.maxAnisotropy);
    this.assets.arraySize = this.settings.graphics.preset === 'low' ? 512 : 1024;
    this.sky = new Sky();
    this.scene.add(this.sky.mesh);
    this.skyScene.add(new THREE.Mesh(this.sky.mesh.geometry, this.sky.mesh.material));
    const flakes = { low: 4500, medium: 8000, high: 12000, ultra: 15000 }[this.settings.graphics.preset];
    this.env = new Environment(MENU_SEED, this.sky, this.bus, flakes);
    this.scene.add(this.env.sun, this.env.sun.target, this.env.hemi, this.env.snowfall.mesh);
    this.scene.fog = this.env.fog;
    this.heli = new Helicopter();
    this.heli.addLightsTo(this.scene);
    // Two point lights reserved for the session (the stove glow and the rifle's muzzle flash),
    // so a new mission does not change the scene's light count (see borrowPointLight).
    for (let i = 0; i < 2; i++) {
      const l = new THREE.PointLight(0xffffff, 0, 10, 2);
      this.scene.add(l);
      this.lightPool.push(l);
    }
    this.scene.add(this.heli.root);
    this.scene.add(this.wash.points);
    this.flashlight = new THREE.SpotLight(0xfff4e0, 0, 45, 0.42, 0.55, 1.4);
    this.flashlight.position.set(0.2, -0.2, -0.62); // at the lens of the flashlight in the right hand
    this.flashlight.target.position.set(0, -0.2, -5);
    this.camera.add(this.flashlight, this.flashlight.target, this.breath.group);
    this.scene.add(this.camera);
    this.hands = new Hands(this.assets);
    this.hands.setFov(this.settings.viewmodelFov);
    this.renderer.setViewmodel(this.hands);
    this.renderer.apply(this.settings.graphics, this.env.sun);
    this.renderer.renderer.info.autoReset = false;
    this.camera.fov = this.settings.fov;
    window.addEventListener('resize', () => this.renderer.resize());

    this.decisions = new DecisionEngine(this.bus, () => this.decisionContext());
    this.rewireBus();

    this.assets.onProgress = (f, label) => this.screens.setLoading(0.1 + f * 0.25, `Loading ${label.split('/').pop()}`);
    // The menu backdrop is the next expedition's own world, built now, so Begin cuts
    // straight to the helicopter instead of generating a world first.
    this.seed = this.freshSeed();
    const heliModel = this.heli.load(this.assets); // falls back to the primitive helicopter on failure
    await this.buildWorld(this.seed);
    await heliModel;
    // Upload the textures the flight and the mission will need now, behind the loading
    // screen, so the cut to the helicopter does not stall on the first frames.
    this.screens.setLoading(0.97, 'Packing the helicopter');
    await this.warmTextures();
    this.screens.hideLoading();
    this.enterMenu();
    this.renderer.renderer.setAnimationLoop(() => this.frame());
  }

  private worldReady = false;

  private async buildWorld(seed: number) {
    this.worldReady = false;
    if (this.world) {
      this.scene.remove(this.world.group);
      this.world.dispose();
    }
    this.mission?.dispose();
    this.mission = null;
    this.interactions.clear();
    this.world = new World(seed);
    await this.world.build(this.assets, this.settings.graphics, (f, l) => this.screens.setLoading(0.35 + f * 0.6, l));
    this.scene.add(this.world.group);
    this.env.shadowRange = this.settings.graphics.shadowQuality >= 3 ? 90 : 70;
    this.player = new Player(this.world.hf, this.world.collision);
    this.player.waterAt = (x, z) => this.world.waterLevel(x, z);
    this.player.onFootstep = (s, k) => this.audio.footstep(s, k);
    this.player.onLand = (v) => {
      if (v > 7.5) {
        const dmg = (v - 7.5) * 6;
        this.survival.damage(dmg, 'a fall');
        this.bus.emit('player:damaged', { amount: dmg, cause: 'fall' });
        this.flashDamage();
      }
    };
    this.mapRenderer = new MapRenderer(this.world.hf);
    // Print the map now: the 3D map sheet in your hands carries the same print.
    this.mapRenderer.baseMap(1000);
    // Winter: settle snow on every outdoor material, but never inside buildings.
    snowAll(this.world.group);
    this.world.structures.shelters.slice(0, MAX_SHELTERS).forEach((sh, i) => {
      shared.uShelterA.value[i].set(sh.x, sh.z, sh.hx - 0.05, sh.hz - 0.05);
      shared.uShelterB.value[i].set(Math.cos(sh.ry), Math.sin(sh.ry), sh.y0, sh.y0 + 2.6);
    });
    this.world.forest.update(this.camera.position, true);
    // Far billboards are baked from the real (now snowed) tree materials.
    this.world.farForest.bake(this.renderer.renderer);
    this.compileWarmup();
    this.worldReady = true;
  }

  /** Models the mission and wildlife add after the world is built (loaded here once; the loader caches them). */
  private static readonly MISSION_MODELS = ['station_generator', 'vintage_flashlight', 'vintage_radio_transceiver', 'wooden_crate_02', 'tree_stump_01', 'hatchet', 'rifle', 'water_bottle', 'camp_stove', 'fuel_can', 'meat_bag', 'cooked_meat', 'moose', 'caribou', 'grizzly', 'hare'];

  /** Sends every texture in the scene (hidden objects too) and in the mission's models to the GPU now. */
  private async warmTextures() {
    const r = this.renderer.renderer;
    const seen = new Set<THREE.Texture>();
    const upload = (root: THREE.Object3D) =>
      root.traverse((o) => {
        const m = (o as THREE.Mesh).material;
        if (!m) return;
        for (const mat of Array.isArray(m) ? m : [m]) {
          for (const v of Object.values(mat)) {
            if (v instanceof THREE.Texture && !seen.has(v)) {
              seen.add(v);
              try {
                r.initTexture(v);
              } catch {
                /* best effort */
              }
            }
          }
        }
      });
    upload(this.scene);
    upload(this.heli.root);
    const models = await Promise.all(Game.MISSION_MODELS.map((n) => this.assets.gltf(n)));
    for (const g of models) if (g) upload(g.scene);
  }

  private compileWarmup() {
    try {
      // Include the helicopter (hidden behind the menu) so its materials are ready when the flight starts.
      const heliShown = this.heli.root.visible;
      this.heli.root.visible = true;
      this.renderer.renderer.compile(this.scene, this.camera);
      this.heli.root.visible = heliShown;
    } catch {
      /* compile is best-effort */
    }
  }

  private wireUI() {
    const S = this.screens;
    migrateSeeds(loadReports(), this.lastSeed());
    S.expeditions = () => loadExpeditions();
    S.onNewExpedition = (name) => {
      // Use the world already built behind the menu when it has not been played yet.
      const ready = !this.worldUsed && !loadExpeditions().some((x) => x.seed === this.world.seed) ? this.world.seed : undefined;
      const e = createExpedition(name, this.testMode && this.testSeed !== null ? this.testSeed : ready);
      this.startExpedition(e.seed, e);
    };
    S.onReplay = (id) => {
      const e = getExpedition(id);
      if (e) this.startExpedition(e.seed, e);
    };
    S.checkpointFor = (id) => {
      const cp = loadCheckpoint(id);
      return cp ? describeCheckpoint(cp) : null;
    };
    S.onContinue = (id) => {
      const e = getExpedition(id);
      const cp = loadCheckpoint(id);
      if (e && cp) this.startExpedition(e.seed, e, cp);
    };
    S.onRename = (id, name) => nameProblem(name, id) ?? (renameExpedition(id, name) ? null : 'That name could not be saved.');
    S.onDelete = (id) => deleteExpedition(id);
    S.onWarmUp = () => void this.audio.start().catch(() => {});
    S.onResume = () => this.resume();
    S.onRestart = () => this.startExpedition(this.seed, this.expedition ?? undefined);
    S.onSaveQuit = () => this.saveAndQuit();
    S.onQuitUnsaved = () => this.quitToMenu();
    S.goalView = () => this.mission?.goalView() ?? null;
    S.lastSave = () => {
      const cp = this.expedition ? loadCheckpoint(this.expedition.id) : null;
      return cp ? describeCheckpoint(cp) : null;
    };
    S.onSettingsChanged = (s) => {
      saveSettings(s);
      this.camera.fov = s.fov;
      this.camera.updateProjectionMatrix();
      this.hands.setFov(s.viewmodelFov);
      this.hud.subtitles = s.subtitles;
      Object.assign(this.audio.volumes, { master: s.volumeMaster, ambience: s.volumeAmbience, effects: s.volumeEffects, music: s.volumeMusic });
      this.audio.applyVolumes();
      this.renderer.apply(s.graphics, this.env.sun);
      this.world?.setRenderDistance(s.graphics.renderDistance);
      this.world?.forest.setShadows(s.graphics.shadowQuality > 0);
    };
    this.modals.onClose = () => {
      if (this.state === 'modal') this.resumeFromModal();
    };
    this.input.onLockChange = (locked) => {
      if (!locked && this.state === 'playing' && !this.intentionalUnlock && !this.testMode) this.pause();
      this.intentionalUnlock = false;
    };
    // Browsers only allow sound after a user gesture: start the ambience
    // (wind over the ridge) on the first click or key press on the menu.
    const wake = () => {
      if (this.state !== 'menu' && this.state !== 'loading') return;
      void this.audio.start().then(() => {
        Object.assign(this.audio.volumes, { master: this.settings.volumeMaster, ambience: this.settings.volumeAmbience, effects: this.settings.volumeEffects, music: this.settings.volumeMusic });
        this.audio.applyVolumes();
      });
      window.removeEventListener('pointerdown', wake);
      window.removeEventListener('keydown', wake);
    };
    window.addEventListener('pointerdown', wake);
    window.addEventListener('keydown', wake);
    this.input.onKey = (code, ev) => {
      if (this.state === 'intro' && ['Space', 'Enter', 'Escape'].includes(code)) {
        this.skipIntro();
        return true;
      }
      if (this.state === 'modal') {
        if (code === 'Escape' || (code === 'KeyM' && this.modals.current === 'map')) {
          if (this.modals.current !== 'dialog') {
            this.modals.close();
            return true;
          }
        }
        return true;
      }
      if (this.state === 'paused' && code === 'Escape') {
        if (this.screens.panelOpen) this.screens.closePanel();
        else this.resume();
        return true;
      }
      if (this.state === 'menu' && code === 'Escape') {
        this.screens.closePanel();
        return true;
      }
      if (this.state === 'playing') {
        if (code === 'KeyM') {
          this.openMap();
          return true;
        }
        if (code === 'KeyF') {
          this.toggleTool('flashlight');
          return true;
        }
        if (code === 'KeyQ') {
          this.dropHeld(ev.shiftKey);
          return true;
        }
        if (code === 'KeyX') {
          this.putAwayHeld();
          return true;
        }
        if (code === 'KeyG') {
          this.toggleTool('compass');
          return true;
        }
        const digit = /^Digit([1-9])$/.exec(code);
        if (digit) {
          this.pressHotbar(Number(digit[1]) - 1);
          return true;
        }
        if (code === 'Escape') {
          this.pause();
          return true;
        }
      }
      return false;
    };
    // Pointer lock refused (embedded browser, or re-lock too soon after Esc):
    // keep playing with drag-to-look instead of bouncing to the pause menu.
    let lockHintShown = false;
    this.input.onLockError = () => {
      if (this.state !== 'playing' || lockHintShown) return;
      lockHintShown = true;
      this.hud.notify('Mouse capture is not available here. Hold the left mouse button and drag to look, or click the scene to try again.', 'info', 9000);
    };
    // Clicking the canvas while playing re-acquires pointer lock.
    this.canvas.addEventListener('click', () => {
      if (this.state === 'playing' && !this.input.locked) this.input.lock();
    });
  }

  /** True once an expedition has been played in the current world (trees felled, items moved). */
  private worldUsed = false;

  /** A seed no saved expedition uses yet. */
  private freshSeed(): number {
    const used = new Set(loadExpeditions().map((e) => e.seed));
    let seed = makeSeed();
    while (used.has(seed)) seed = makeSeed();
    return seed;
  }

  /** Back to the menu after a run: build an unplayed world for the next expedition behind the loading screen. */
  private async freshMenu(then?: () => void) {
    if (this.worldUsed) {
      this.reportEl?.remove();
      this.reportEl = null;
      this.screens.loading.classList.remove('hidden');
      this.screens.loading.style.opacity = '1';
      this.screens.setLoading(0.35, 'Preparing the next expedition');
      this.seed = this.freshSeed();
      await this.buildWorld(this.seed);
      await this.warmTextures();
      this.worldUsed = false;
      this.screens.hideLoading();
    }
    this.enterMenu();
    then?.();
  }

  private lastSeed(): number | null {
    const v = localStorage.getItem('bz.lastSeed');
    return v === null ? null : Number(v) >>> 0;
  }

  /* ============================================================ States */
  private enterMenu() {
    this.state = 'menu';
    this.reportEl?.remove();
    this.reportEl = null;
    this.hud.show(false);
    this.hud.clearCaptions();
    this.heli.root.visible = false;
    this.screens.showPause(false);
    this.screens.showMenu(true);
    this.screens.setLetterbox(false);
    // Menu backdrop: a clear, low-sun December afternoon over the ranges, with
    // a breeze and a few drifting flakes.
    this.env.setMenuAmbience();
    this.env.time = 15 * 60 + 5;
    this.input.unlock();
    this.audio.setHelicopter(0, 0);
  }

  /** Automated tests: graphics presets. */
  readonly presetsForTest = PRESETS;

  /** Automated tests: landmark positions. */
  landmarksForTest() {
    return LANDMARKS.map((l) => ({ id: l.id, x: l.x, z: l.z }));
  }

  /**
   * Starts an expedition. `exp` is the named expedition being played; tests
   * may pass only a seed, which then plays an unnamed (unsaved) expedition
   * unless one already uses that seed.
   */
  async startExpedition(seed: number, exp?: Expedition, cp?: Checkpoint) {
    this.expedition = exp ?? findBySeed(seed);
    if (this.expedition) touchExpedition(this.expedition.id);
    // Starting over discards the saved progress of the last attempt.
    if (this.expedition && !cp) clearCheckpoint(this.expedition.id);
    this.pendingCheckpoint = null;
    const audioReady = this.audio.start();
    Object.assign(this.audio.volumes, { master: this.settings.volumeMaster, ambience: this.settings.volumeAmbience, effects: this.settings.volumeEffects, music: this.settings.volumeMusic });
    this.audio.applyVolumes();
    this.screens.showMenu(false);
    this.screens.showPause(false);
    this.reportEl?.remove();
    this.reportEl = null;
    this.input.unlock();
    if (seed === this.world.seed && !this.worldUsed) {
      // The unplayed world behind the menu: nothing to rebuild, start at once.
      this.mission?.dispose();
      this.mission = null;
      this.interactions.clear();
      this.player.distance = 0;
    } else {
      this.screens.loading.classList.remove('hidden');
      this.screens.loading.style.opacity = '1';
      await this.buildWorld(seed);
      this.screens.hideLoading();
    }
    this.worldUsed = true;
    this.seed = seed;
    localStorage.setItem('bz.lastSeed', String(seed));
    // Reset systems
    this.bus.clear();
    this.rewireBus();
    this.inventory.reset();
    this.survival.reset();
    this.decisions.reset();
    this.env.reset(seed);
    this.realSeconds = 0;
    this.route = [];
    this.consumed.clear();
    this.outcome = null;
    this.compassUp = false;
    this.clearHeld();
    this.flare?.light.removeFromParent();
    this.flare?.mesh.removeFromParent();
    this.flare = null;
    this.mission = new Mission(this);
    // The mission loads its item models during the intro flight (it is not needed until
    // you land), so Begin cuts straight to the helicopter.
    const mission = this.mission;
    this.missionReady = cp ? mission.setup() : new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))).then(() => mission.setup());
    this.gameStartClock = this.env.clock();
    this.gameStartTime = this.env.time;
    // Audio resumes in the background; the flight's sound fades in as it does.
    void audioReady.catch(() => {});
    if (cp) {
      await this.missionReady;
      this.applyCheckpoint(cp);
      return;
    }
    const lz = landmark('lz');
    this.player.spawn(lz.x + 7, lz.z - 6, -0.8);
    this.startIntro();
  }

  /**
   * Point lights kept in the scene all session. Adding or removing a light changes the
   * scene's light count, and three.js then recompiles every material (a stall of about
   * half a second), so systems borrow one of these and give it back on dispose.
   */
  private lightPool: THREE.PointLight[] = [];

  borrowPointLight(color: number, distance: number, decay = 2): THREE.PointLight {
    let l = this.lightPool.pop();
    if (!l) {
      l = new THREE.PointLight();
      this.scene.add(l);
    }
    l.color.set(color);
    l.distance = distance;
    l.decay = decay;
    l.intensity = 0;
    return l;
  }

  returnPointLight(l: THREE.PointLight | null | undefined) {
    if (!l) return;
    l.intensity = 0;
    if (!this.lightPool.includes(l)) this.lightPool.push(l);
  }

  /** Resolves once the current mission's setup has finished (it overlaps the intro flight). */
  private missionReady: Promise<void> = Promise.resolve();

  /* ----------------------------------------------------------- Checkpoints */
  private pendingCheckpoint: { label: string; at: number } | null = null;

  /** Asks for a checkpoint; it is written once play is calm (no dialog, no flight under way). */
  requestCheckpoint(label: string) {
    this.pendingCheckpoint = { label, at: this.realSeconds };
  }

  private tryCheckpoint() {
    const p = this.pendingCheckpoint;
    if (!p || this.state !== 'playing' || !this.mission || !this.expedition || this.outcome) return;
    if (this.realSeconds - p.at < 2 || this.modals.open || !this.mission.canCheckpoint()) return;
    this.pendingCheckpoint = null;
    const cp = this.writeCheckpoint(p.label);
    if (cp) this.hud.notify(`Progress saved · ${describeCheckpoint(cp)}`, 'info', 2500);
  }

  /**
   * Pause menu: save right here and go back to the menu. If this moment cannot be saved
   * (the helicopter is in the air, say), nothing happens and the reason comes back, so the
   * pause menu can offer to quit to the last save instead.
   */
  private saveAndQuit(): string | null {
    if (!this.mission || !this.expedition) return 'This run has no expedition to save to.';
    const blocked = this.mission.saveBlocker();
    if (blocked) return blocked;
    if (!this.writeCheckpoint('Saved and quit')) return 'This browser would not store the save (storage may be full or turned off).';
    this.quitToMenu();
    return null;
  }

  /** Leaves the run for the main menu. Nothing is recorded as an attempt; the save is kept. */
  private quitToMenu() {
    if (this.state !== 'paused' && this.state !== 'playing') return;
    this.pendingCheckpoint = null;
    if (this.modals.open) this.modals.close();
    this.screens.showPause(false);
    this.hud.show(false);
    this.hud.setPrompt(null);
    this.hud.clearCaptions();
    this.audio.setHelicopter(0, 0);
    this.audio.setStatic(0);
    this.state = 'paused';
    this.intentionalUnlock = true;
    this.input.unlock();
    void this.freshMenu(() => this.screens.setFade(0, 1));
  }

  private writeCheckpoint(label: string): Checkpoint | null {
    if (!this.mission || !this.expedition) return null;
    const pl = this.player;
    const cp: Checkpoint = {
      version: 2,
      expeditionId: this.expedition.id,
      seed: this.seed,
      label,
      clock: this.env.clock(),
      day: Math.floor(this.env.time / 1440) + 1,
      savedAt: new Date().toISOString(),
      data: {
        game: { realSeconds: this.realSeconds, route: this.route, consumed: [...this.consumed], gameStartClock: this.gameStartClock, gameStartTime: this.gameStartTime, player: { x: pl.position.x, z: pl.position.z, yaw: pl.yaw, pitch: pl.pitch, distance: pl.distance } },
        env: this.env.snapshot(),
        inventory: this.inventory.snapshot(),
        survival: this.survival.snapshot(),
        decisions: this.decisions.snapshot(),
        mission: this.mission.snapshot(),
      },
    };
    return saveCheckpoint(cp) ? cp : null;
  }

  /** Continue: the world and mission are freshly built; put the saved state back and play. */
  private applyCheckpoint(cp: Checkpoint) {
    const d = cp.data as any;
    this.env.restore(d.env);
    this.inventory.restore(d.inventory);
    this.survival.restore(d.survival);
    this.decisions.restore(d.decisions);
    this.realSeconds = d.game.realSeconds;
    this.route = d.game.route;
    this.consumed = new Map(d.game.consumed);
    this.gameStartClock = d.game.gameStartClock;
    this.gameStartTime = d.game.gameStartTime;
    this.mission!.restore(d.mission);
    const p = d.game.player;
    this.player.spawn(p.x, p.z, p.yaw);
    this.player.pitch = p.pitch;
    this.player.distance = p.distance;
    this.heli.root.visible = false;
    this.departT = -1;
    this.state = 'playing';
    this.screens.setLetterbox(false);
    this.screens.skipHint.classList.add('hidden');
    this.hud.show(true);
    this.hud.clearCaptions();
    this.screens.setFade(1, 0);
    this.screens.setFade(0, 1.4);
    this.hud.notify(`Continuing ${this.expedition?.name ?? 'the expedition'} · ${describeCheckpoint(cp)}`, 'info', 4000);
    this.intentionalUnlock = false;
    this.input.lock();
    window.setTimeout(() => {
      if (this.state === 'playing' && !this.input.locked && !this.input.lockBlocked && !this.testMode) this.pause();
    }, 600);
  }

  /** EventBus.clear() drops listeners; re-register the game-level ones. */
  private rewireBus() {
    this.bus.on('caption', (c) => this.hud.caption(c.speaker, c.text, c.duration, c.kind));
    this.bus.on('notify', (n) => this.hud.notify(n.text));
    this.bus.on('decision:recorded', ({ record }) => this.hud.notify(`Decision recorded: ${record.title}`, 'decision', 3500));
    this.bus.on('lightning', ({ distance }) => this.audio.thunder(distance));
    this.bus.on('item:removed', ({ itemId, count, reason }) => {
      if (reason !== 'discarded' && reason !== 'dropped') this.consumed.set(itemId, (this.consumed.get(itemId) ?? 0) + count);
    });
  }

  pause() {
    if (this.state !== 'playing') return;
    this.state = 'paused';
    this.screens.showTitle(false);
    this.screens.showPause(true);
    this.hud.setPrompt(null);
    this.intentionalUnlock = true;
    this.input.unlock();
  }

  resume() {
    this.screens.showPause(false);
    this.state = 'playing';
    this.input.lock();
  }

  pauseForModal() {
    if (this.state !== 'playing') return;
    this.state = 'modal';
    this.screens.showTitle(false);
    this.hud.setPrompt(null);
    this.intentionalUnlock = true;
    this.input.unlock();
  }

  /** Hold the game still (a sleep or rest fade) without a dialog or releasing the mouse. */
  pauseQuiet() {
    if (this.state !== 'playing') return;
    this.state = 'modal';
    this.hud.setPrompt(null);
  }

  resumeFromModal() {
    if (this.state !== 'modal' && this.state !== 'playing') return;
    if (this.modals.open) this.modals.close();
    this.state = 'playing';
    this.input.lock();
    // If pointer lock could not be re-acquired (no user gesture), show pause.
    window.setTimeout(() => {
      if (this.state === 'playing' && !this.input.locked && !this.input.lockBlocked && !this.testMode) this.pause();
    }, 350);
  }

  /* ----------------------------------------------------------- The hand and the hotbar */
  /**
   * The one item in your hand (null: empty-handed) and the hotbar slot it was taken
   * from. Taking something else puts it away: the rifle is slung, the flashlight
   * switched off, the compass lowered. Q drops what is in your hand, and only that.
   */
  private held: string | null = null;
  private heldSlot = -1;

  /** The pack's slots, in the order items were picked up (clothing being worn takes none). */
  private hotbarIds(): string[] {
    return this.inventory.slotIds().filter((id) => ITEMS[id]);
  }

  /** Hotbar slot of the held item: the slot it came from if that still holds it, else the first that does. */
  private heldIndex(): number {
    if (!this.held) return -1;
    const ids = this.hotbarIds();
    return ids[this.heldSlot] === this.held ? this.heldSlot : ids.indexOf(this.held);
  }

  private clearHeld() {
    this.held = null;
    this.heldSlot = -1;
  }

  /** Takes an item in hand (null: empty hands), putting away whatever was held. */
  private hold(id: string | null, slot = -1) {
    const prev = this.held;
    if (prev && prev !== id) this.putAway(prev);
    this.held = id;
    this.heldSlot = id ? (slot >= 0 ? slot : this.hotbarIds().indexOf(id)) : -1;
    if (!id || id === prev) return;
    const hunt = this.mission?.hunt;
    if (id === 'rifle' && hunt && !hunt.carried) {
      const msg = hunt.toggle();
      if (msg) this.hud.notify(msg, 'info', 4500);
    } else if (id === 'flashlight' && !this.inventory.flashlightOn) this.mission?.toggleFlashlight();
    else if (id === 'compass' && !this.compassUp) {
      this.compassUp = true;
      this.mission?.onNavigationCheck();
    }
  }

  /** What putting an item away does to it. */
  private putAway(id: string) {
    const hunt = this.mission?.hunt;
    if (id === 'rifle' && hunt?.carried) {
      const msg = hunt.toggle();
      if (msg) this.hud.notify(msg, 'info', 2500);
    } else if (id === 'flashlight' && this.inventory.flashlightOn) this.mission?.toggleFlashlight();
    else if (id === 'compass') this.compassUp = false;
  }

  /**
   * Keeps the hand in step with the rest of the game, once a frame: a held item that
   * was used up, dropped or slung leaves the hand; a rifle carried, a flashlight
   * switched on or a compass raised some other way (an action, a test hook) becomes
   * the held item, which puts the previous one away.
   */
  private syncHeld() {
    const inv = this.inventory;
    const hunt = this.mission?.hunt;
    if (this.held && !inv.has(this.held)) {
      if (this.held === 'compass') this.compassUp = false;
      this.clearHeld();
    }
    if ((this.held === 'rifle' && !hunt?.carried) || (this.held === 'compass' && !this.compassUp)) this.clearHeld();
    if (hunt?.carried && inv.has('rifle') && this.held !== 'rifle') this.hold('rifle');
    else if (inv.flashlightOn && inv.has('flashlight') && this.held !== 'flashlight') this.hold('flashlight');
    else if (this.compassUp && inv.has('compass') && this.held !== 'compass') this.hold('compass');
  }

  /** F and G: take the flashlight or compass in hand, or put it away again. */
  private toggleTool(id: 'flashlight' | 'compass') {
    if (!this.inventory.has(id)) {
      this.hud.notify(`You have no ${id}`);
      return;
    }
    if (this.held !== id) return this.hold(id);
    // A dead flashlight in your hand: F tries it again (it says the battery is empty).
    if (id === 'flashlight' && !this.inventory.flashlightOn) return void this.mission?.toggleFlashlight();
    this.hold(null);
  }

  /** X: put away whatever is in your hand. */
  private putAwayHeld() {
    if (!this.held) return;
    const name = ITEMS[this.held]?.name ?? this.held;
    const quiet = this.held === 'rifle'; // slinging the rifle says so itself
    this.hold(null);
    if (!quiet) this.hud.notify(`Put away: ${name}`, 'info', 1800);
  }

  /** Q: drop one of the item in your hand (Shift+Q: that slot's whole stack). */
  private dropHeld(all: boolean) {
    const id = this.held;
    if (!id) {
      this.hud.notify('You are not holding anything. Press an item\'s number (1–9) to take it in hand, then Q drops it. Shift+Q drops the whole stack.', 'info', 4500);
      return;
    }
    const slot = this.inventory.slots().filter((sl) => ITEMS[sl.id])[this.heldIndex()];
    const msg = this.mission?.drop(id, all ? slot?.n ?? 1 : 1);
    if (msg) this.hud.notify(msg);
    if (!this.inventory.has(id)) {
      if (id === 'compass') this.compassUp = false;
      this.clearHeld();
    }
  }

  /** What the first-person hands show this frame. */
  private updateHands(dt: number) {
    const inv = this.inventory;
    const surv = this.survival;
    let held: string | null = this.held;
    const hunt = this.mission?.hunt;
    const chop = this.mission?.bush?.chopPhase ?? null;
    // Felling takes the hatchet for the swing, and the held item goes back after.
    if (this.mission?.bush?.felling) held = 'axe';
    else if (!held && inv.has('axe')) {
      // Empty-handed at a tree you can work: the hatchet comes out.
      const prompt = this.interactions.current?.id === 'tree-work' ? this.interactions.current.prompt() ?? '' : '';
      if (prompt.startsWith('Fell') || prompt.startsWith('Cut')) held = 'axe';
    }
    const p = this.player.position;
    this.hands.update(dt, {
      visible: this.hands.root.visible,
      moving: this.player.moving,
      sprinting: this.player.sprinting,
      phase: this.player.stridePhase,
      warmth: surv.warmth,
      frost: surv.frost,
      handwear: inv.handwear(),
      parka: inv.wearing('parka'),
      held,
      heat: Math.max(this.nearStove ? 0.8 : 0, this.sheltered ? 0 : this.mission?.bush?.heatAt(p) ?? 0),
      snow: this.sheltered ? 0 : this.env.w.snow,
      reducedMotion: this.settings.reducedMotion,
      aim: hunt?.aim ?? 0,
      recoil: hunt?.recoil ?? 0,
      chop,
    });
  }

  private updateHotbar() {
    const inv = this.inventory;
    this.syncHeld();
    const sel = this.heldIndex();
    const slots = inv.slots().filter((sl) => ITEMS[sl.id]);
    const items: HotbarItem[] = slots.slice(0, HOTBAR_SLOTS).map(({ id, n }, i) => {
      const def = ITEMS[id];
      let badge = def.stackable && n > 1 ? String(n) : '';
      if (id === 'water') badge = `${inv.water.liters.toFixed(1)}L`;
      if (id === 'flashlight') badge = `${Math.round(inv.flashlightCharge)}%`;
      if (id === 'rifle') badge = `${this.mission?.hunt?.mag ?? 0}/${MAG_SIZE}`;
      const active = (id === 'rifle' && !!this.mission?.hunt?.carried) || (id === 'flashlight' && inv.flashlightOn) || (id === 'compass' && this.compassUp) || (id === 'blanket' && inv.blanketActive > 0) || (id === 'handwarmer' && inv.handwarmerActive > 0);
      return { id, name: def.name, badge, active, selected: i === sel };
    });
    this.hud.setHotbar(
      items,
      this.inventory.slotsUsed(),
      this.inventory.weight(),
      this.inventory.ids().filter((id) => this.inventory.wearing(id)).map((id) => ITEMS[id].name),
      this.held ? ITEMS[this.held]?.name ?? '' : '',
    );
  }

  /**
   * Number key on the hotbar: takes that item in hand (putting away whatever was
   * held; the rifle comes up ready, the flashlight switches on, the compass is
   * raised). The same number again puts it away, like X. Nothing is used by a
   * number key: E uses the item in hand (see useHeld), so one stray key press
   * cannot waste a flare or the first-aid kit. The map is looked at, not carried:
   * its key opens it.
   */
  private pressHotbar(i: number) {
    const id = this.hotbarIds()[i];
    if (!id) return;
    const def = ITEMS[id];
    this.hud.pulseSlot(i);
    if (id === 'map') return this.openMap();
    if (this.held === id) return this.putAwayHeld();
    this.hold(id, i);
    if (id === 'rifle' || id === 'compass') return; // the rifle says so itself; the compass shows
    if (id === 'flashlight') return void this.hud.notify('Flashlight in hand · E or F to switch it on or off · X to put away', 'info', 3000);
    const { label } = this.heldUse(id);
    if (label) this.hud.notify(`${def.name} in hand: E to ${label.toLowerCase()} · Q to drop · X to put away`, 'info', 3500);
    else this.hud.notify(`${def.name} in hand: ${def.description} (Q to drop, X to put away)`, 'info', 4000);
  }

  /** What E does with an item in hand: the action for Mission.useItem and its label (none: no use of its own). */
  private heldUse(id: string): { label?: string; action: string } {
    const def = ITEMS[id];
    // Everything is used from the hand (there is no backpack screen): a spare pair of
    // gloves or mittens goes on, tablets treat the bottle, an empty bottle means snow.
    const emptyBottle = id === 'water' && this.inventory.water.liters <= 0.01;
    const label = emptyBottle ? 'Eat a handful of snow (it costs body heat)' : id === 'tablets' ? 'Treat the water in your bottle' : def?.useLabel ?? (id === 'gloves' || id === 'mittens' ? 'Put them on' : undefined);
    const action = emptyBottle ? 'eat-snow' : id === 'tablets' ? 'treat-water' : id === 'gloves' || id === 'mittens' ? `wear-${id}` : id;
    return { label, action };
  }

  /**
   * E with no interaction in focus: use the item in hand. The rifle fires (it is up
   * whenever it is in hand), the flashlight switches on or off, the compass and items
   * with no use of their own do nothing; everything else is used (drink, eat, light,
   * put on...).
   */
  private useHeld() {
    const id = this.held;
    if (!id || !this.inventory.has(id)) return;
    if (id === 'rifle') return void this.mission?.hunt?.trigger();
    if (id === 'flashlight') return void this.mission?.toggleFlashlight();
    if (id === 'compass' || id === 'map') return;
    const { label, action } = this.heldUse(id);
    if (!label) return;
    const msg = this.mission?.useItem(action);
    if (msg) this.hud.notify(msg);
  }

  openMap() {
    if (!this.inventory.has('map')) {
      this.hud.notify('You do not have a map yet');
      return;
    }
    const show = () => {
      this.pauseForModal();
      this.mission?.onNavigationCheck();
      const p = this.player.position;
      this.modals.showMap(this.mapRenderer, this.inventory.has('compass') ? this.player.heading() : null, { x: p.x, z: p.z, yaw: this.player.yaw }, this.mission?.objectiveTarget() ?? null);
    };
    // Unfold the paper map in both hands first, then open it.
    if (this.state === 'playing' && !this.hands.busy) {
      this.hands.play('map');
      window.setTimeout(() => {
        if (this.state === 'playing') show();
      }, 450);
    } else show();
  }

  flashDamage() {
    this.damageFlash = 1;
  }

  startFlare(pos: THREE.Vector3) {
    const light = new THREE.PointLight(0xff3a1a, 60, 40, 2);
    light.position.copy(pos).add(new THREE.Vector3(0, 1.4, 0));
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffb0a0 }));
    mesh.position.copy(light.position);
    this.scene.add(light, mesh);
    this.flare = { light, mesh, t: 0 };
  }

  /* ============================================================ Intro */
  private introPath!: THREE.CatmullRomCurve3;
  private introYaw = 0;

  private startIntro() {
    this.state = 'intro';
    this.introT = 0;
    this.hud.show(false);
    this.screens.setLetterbox(true);
    this.screens.skipHint.classList.remove('hidden');
    const lz = landmark('lz');
    const gy = this.world.hf.height(lz.x, lz.z);
    // Approach from the west, descending, but always clear of the canopy (Airspace), then a
    // vertical descent into the clearing.
    this.introPath = approachPath(
      this.world.airspace,
      [new THREE.Vector2(lz.x - 330, lz.z + 120), new THREE.Vector2(lz.x - 210, lz.z + 60), new THREE.Vector2(lz.x - 90, lz.z + 20),
        new THREE.Vector2(lz.x - 25, lz.z + 4), new THREE.Vector2(lz.x - 2, lz.z + 2)],
      [150, 120, 70, 30, 22],
      new THREE.Vector3(lz.x - 2, gy + 0.1, lz.z + 2),
    );
    this.introYaw = Math.atan2(330, -120);
    this.heli.root.visible = true;
    this.heli.rotorSpeed = 1;
    this.env.time = this.gameStartTime;
    this.mission?.say('Pilot', 'Caribou Fork coming up. Nearest road is a long way south of here. That is the station clearing below us.', 5000, 'radio', 2.5);
    this.mission?.say('Pilot', 'Forecast has snow coming in late in the week. You should have three good days before it. I will be back for you then.', 6000, 'radio', 8);
  }

  private updateIntro(dt: number) {
    this.introT += dt;
    const T = 16;
    const k = Math.min(1, this.introT / T);
    const e = 1 - Math.pow(1 - k, 2.2);
    const pos = this.introPath.getPointAt(e);
    const ahead = this.introPath.getPointAt(Math.min(1, e + 0.02));
    const H = this.heli.root;
    H.position.copy(pos);
    // Heading from horizontal motion only: in the vertical descent it holds the last heading.
    const dir = ahead.clone().sub(pos);
    if (dir.x * dir.x + dir.z * dir.z > 0.04) this.introYaw = Math.atan2(-dir.x, -dir.z);
    H.rotation.set(-0.08 * (1 - k), this.introYaw, Math.sin(this.introT * 0.4) * 0.03);
    this.windBoost = Math.max(this.windBoost, k > 0.8 ? (k - 0.8) * 5 : 0);
    if (k > 0.85) this.emitWash(H.position, 40 * dt * 60);
    // First-person camera in the cabin
    H.updateMatrixWorld(true);
    const seat = this.heli.body.localToWorld(this.heli.seat.clone());
    this.camera.position.copy(seat);
    const shake = this.settings.reducedMotion ? 0 : 0.004;
    const look = 0.5 + Math.sin(this.introT * 0.25) * 0.25;
    this.camera.quaternion.copy(H.quaternion).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.22 + Math.sin(this.introT * 7) * shake, -look - 0.15, Math.sin(this.introT * 11) * shake, 'YXZ')));
    this.audio.setHelicopter(0.85, 0, 1);
    if (this.introT > T + 0.5) this.finishIntro();
  }

  private skipIntro() {
    if (this.state !== 'intro') return;
    this.finishIntro();
  }

  private finishIntro() {
    this.screens.setFade(1, 0.4);
    this.state = 'ending'; // transitional: hold updates
    window.setTimeout(async () => {
      await this.missionReady;
      const lz = landmark('lz');
      const gy = this.world.hf.height(lz.x, lz.z);
      this.heli.root.position.set(lz.x - 2, gy + 0.1, lz.z + 2);
      this.screens.setLetterbox(false);
      this.screens.skipHint.classList.add('hidden');
      // Facing the supply crate (the first objective), with the helicopter lifting off beyond it.
      const crate = { x: lz.x + 4, z: lz.z - 3 };
      this.player.spawn(lz.x + 6, lz.z - 5, Math.atan2(-(crate.x - (lz.x + 6)), -(crate.z - (lz.z - 5))));
      this.state = 'playing';
      this.departT = 0;
      this.departAway = -1;
      this.departSafe = null;
      this.hud.show(true);
      this.hud.clearCaptions();
      this.mission?.cancelMessages();
      this.mission?.start();
      this.screens.setFade(0, 1.4);
      this.intentionalUnlock = false;
      this.input.lock();
      window.setTimeout(() => {
        if (this.state === 'playing' && !this.input.locked && !this.input.lockBlocked && !this.testMode) this.pause();
      }, 600);
    }, 450);
  }

  private departT = -1;
  /** Departure: time the helicopter started moving away (-1 while climbing), safe altitude every 4 m. */
  private departAway = -1;
  private departSafe: number[] | null = null;
  private departYaw0 = 0;
  private updateDeparture(dt: number) {
    if (this.departT < 0) return;
    this.departT += dt;
    const lz = landmark('lz');
    const gy = this.world.hf.height(lz.x, lz.z);
    const H = this.heli.root;
    const t = this.departT;
    // Lift straight up until clear of the trees around the clearing, then accelerate away to
    // the southeast, never below the safe altitude along the track (Airspace).
    const L = new THREE.Vector3(lz.x - 2, gy + 0.1, lz.z + 2);
    const dirX = 0.753, dirZ = -0.659;
    if (!this.departSafe) {
      const track = Array.from({ length: 251 }, (_, i) => ({ x: L.x + dirX * i * 4, z: L.z + dirZ * i * 4 }));
      this.departSafe = this.world.airspace.safeProfile(track, HELI_CLEAR_RADIUS, HELI_CLEAR_MARGIN, 0.5);
    }
    const safe = this.departSafe;
    const safeAt = (s: number) => {
      const f = Math.min(safe.length - 1.001, s / 4);
      const i = Math.floor(f);
      return safe[i] + (safe[i + 1] - safe[i]) * (f - i);
    };
    const tau = Math.max(0, t - 1.5);
    const yUp = L.y + Math.min(tau, 3) ** 2 + Math.max(0, tau - 3) * 6;
    if (this.departAway < 0 && yUp < safe[0]) {
      H.position.set(L.x, yUp, L.z);
      if (yUp - gy < 30) this.emitWash(H.position, 30 * dt * 60);
      this.windBoost = Math.max(this.windBoost, Math.max(0, 1 - (yUp - gy) / 40));
    } else {
      if (this.departAway < 0) {
        this.departAway = t;
        this.departYaw0 = H.rotation.y;
      }
      const k = t - this.departAway;
      const sDist = 2.13 * k * k;
      const y = Math.max(safe[0] + 6 * k + 0.6 * k * k, safeAt(sDist));
      H.position.set(L.x + dirX * sDist, y, L.z + dirZ * sDist);
      const turn = Math.min(1, k / 3);
      const dYaw = Math.atan2(Math.sin(Math.atan2(-dirX, -dirZ) - this.departYaw0), Math.cos(Math.atan2(-dirX, -dirZ) - this.departYaw0));
      H.rotation.set(0.12 * Math.min(1, k / 2), this.departYaw0 + dYaw * turn * turn * (3 - 2 * turn), 0.05 * Math.min(1, k / 2));
      this.windBoost = Math.max(this.windBoost, Math.max(0, 1 - (y - gy) / 40));
    }
    if (t > 6 && t < 6.2 && this.state === 'playing') this.screens.showTitle(true);
    if (t > 12 && t < 12.2) this.screens.showTitle(false);
    const d = H.position.distanceTo(this.camera.position);
    const toHeli = H.position.clone().sub(this.camera.position).normalize();
    const right = new THREE.Vector3(Math.cos(this.player.yaw), 0, -Math.sin(this.player.yaw));
    this.audio.setHelicopter(Math.min(1, 50 / (d + 8)), toHeli.dot(right), 1);
    if (t > 30) {
      H.visible = false;
      this.departT = -1;
      this.audio.setHelicopter(0, 0);
    }
  }

  /* ============================================================ Ending */
  endMission(outcome: MissionOutcome, cause: string) {
    if (this.outcome) return;
    this.outcome = { outcome, cause };
    this.pendingCheckpoint = null;
    if (this.expedition && outcome === 'rescued') clearCheckpoint(this.expedition.id);
    this.bus.emit('mission:ended', { outcome, cause });
    this.screens.showPause(false);
    if (this.modals.open) this.modals.close();
    this.state = 'ending';
    this.outroT = 0;
    this.hud.show(false);
    this.hud.setPrompt(null);
    this.intentionalUnlock = true;
    this.input.unlock();
    if (outcome === 'rescued') this.screens.setLetterbox(true);
    else this.screens.setFade(1, 2.5);
  }

  private updateOutro(dt: number) {
    if (!this.outcome) return;
    this.outroT += dt;
    if (this.outcome.outcome === 'rescued') {
      // Helicopter lifts off from the pickup zone; camera pulls back over the forest.
      const H = this.heli.root;
      // From inside the Landing Clearing, rising as the aircraft climbs out.
      const m = landmark('lz');
      const gy = this.world.hf.height(H.position.x, H.position.z);
      const t = this.outroT;
      H.position.y = gy + 0.1 + Math.max(0, t - 1) * (2 + t * 1.2);
      H.rotation.y += dt * 0.08;
      this.heli.rotorSpeed = 1;
      this.windBoost = Math.max(this.windBoost, 1);
      const camPos = new THREE.Vector3(m.x + 12 + t * 1.5, gy + 5 + t * 4.5, m.z + 16 + t * 1.2);
      this.camera.position.copy(camPos);
      this.camera.lookAt(H.position.x, H.position.y + 1.5, H.position.z);
      this.audio.setHelicopter(0.8, 0, 1);
      if (t > 7.5 && t < 7.6) this.screens.setFade(1, 2.0);
      if (t > 10) this.showReport();
    } else if (this.outroT > 3) this.showReport();
  }

  private showReport() {
    if (this.state === 'report' || !this.outcome) return;
    this.state = 'report';
    this.screens.setLetterbox(false);
    this.audio.setHelicopter(0, 0);
    this.audio.setStatic(0);
    const report: ExpeditionReport = {
      version: 1,
      seed: this.seed,
      expedition: this.expedition?.name,
      date: new Date().toISOString(),
      outcome: this.outcome.outcome,
      cause: this.outcome.cause,
      realSeconds: this.realSeconds,
      gameStart: this.gameStartClock,
      gameEnd: this.env.clock(),
      distance: this.player.distance,
      landmarks: LANDMARKS.filter((l) => this.mission?.discovered.has(l.id)).map((l) => l.name),
      landmarkTotal: LANDMARKS.length,
      objectives: [...(this.mission?.completed ?? [])].filter((id) => (OBJECTIVE_PATHS[this.outcome!.outcome] ?? OBJECTIVE_PATHS.rescued).includes(id)).map((id) => OBJECTIVES[id]),
      objectiveTotal: (OBJECTIVE_PATHS[this.outcome.outcome] ?? OBJECTIVE_PATHS.rescued).length,
      consumed: [...this.consumed].map(([item, count]) => ({ item, count })),
      records: this.decisions.records,
      scores: this.decisions.scores(),
      overall: overallScore(this.decisions.scores()),
      route: this.route,
      finalVitals: { health: this.survival.health, warmth: this.survival.warmth, wetness: this.survival.wetness, energy: this.survival.energy, hydration: this.survival.hydration, frost: this.survival.frost },
    };
    const exp = this.expedition;
    const cp = exp ? loadCheckpoint(exp.id) : null;
    this.reportEl = buildReport(report, this.mapRenderer, {
      continueFrom: exp && cp ? { label: describeCheckpoint(cp), go: () => this.startExpedition(cp.seed, exp, cp) } : undefined,
      replay: () => this.startExpedition(this.seed, this.expedition ?? undefined),
      newExpedition: () => void this.freshMenu(() => this.screens.showNewExpedition()),
      menu: () => void this.freshMenu(() => this.screens.setFade(0, 1)),
    });
    saveReport(report);
    if (this.expedition) recordAttempt(this.expedition.id, report.outcome, report.overall);
    this.uiRoot.append(this.reportEl);
    this.screens.setFade(0, 0.8);
    (window as any).__LT_LAST_REPORT__ = report;
  }

  /* ============================================================ Loop */
  private decisionContext(): DecisionContext {
    const p = this.player.position;
    const s = this.survival;
    const ex = this.env.exposure();
    return {
      clock: this.env.clock(),
      elapsedMinutes: this.env.elapsedMinutes,
      realSeconds: this.realSeconds,
      weather: this.env.condition(),
      snow: this.env.w.snow,
      wind: this.env.w.wind,
      airC: ex.airC,
      windChillC: ex.windChillC,
      light: this.env.lightLevel(),
      minutesUntilDark: this.env.minutesUntilDark(),
      location: this.world.nearestLandmark(p.x, p.z),
      position: [p.x, p.z],
      health: s.health,
      warmth: s.warmth,
      wetness: s.wetness,
      energy: s.energy,
      hydration: s.hydration,
      frost: s.frost,
      insulation: this.inventory.insulation(),
      inventory: this.inventory.ids(),
      sheltered: this.sheltered,
      stoveLit: this.mission?.stoveLit ?? false,
    };
  }

  private frame() {
    this.clock.update();
    const rawDt = this.clock.getDelta();
    const dt = Math.min(0.05, rawDt);
    const frameStart = performance.now();
    if (this.worldReady) this.renderer.adapt(rawDt, frameStart / 1000, this.lastCpuMs);
    if (!this.worldReady) {
      this.input.endFrame();
      return;
    }
    this.renderer.renderer.info.reset();
    shared.uTime.value += dt;
    const playing = this.state === 'playing';
    if (playing) this.realSeconds += dt;
    if (playing) this.tryCheckpoint();

    switch (this.state) {
      case 'menu':
        this.updateMenuCamera();
        break;
      case 'intro':
        this.updateIntro(dt);
        break;
      case 'playing':
        this.updatePlaying(dt);
        break;
      case 'ending':
        this.updateOutro(dt);
        break;
    }
    this.updateDeparture(dt);
    this.hands.root.visible = (this.state === 'playing' || this.state === 'modal' || this.state === 'paused') && !this.mission?.hunt?.scoped;
    if (this.state !== 'playing') this.hud.setScope(0);

    // Environment & world
    const runClock = playing;
    this.windBoost = Math.max(0, this.windBoost - dt * 0.6);
    this.env.update(dt, runClock, this.camera.position);
    if (this.windBoost > 0) shared.uWind.value.multiplyScalar(1 + this.windBoost * 1.5);
    this.world.update(this.camera.position, dt, 0);
    shared.uSparkle.value = Math.min(1, this.env.sun.intensity / 2.2) * 0.9 + 0.1;
    this.sky.follow(this.camera.position);
    this.heli.update(dt, this.camera.position);
    this.wash.update(dt);
    if (this.flare) {
      this.flare.t += dt;
      this.flare.light.intensity = 50 + Math.random() * 25;
      if (this.flare.t > 60) {
        this.flare.light.removeFromParent();
        this.flare.mesh.removeFromParent();
        this.flare = null;
      }
    }
    // Refresh image-based lighting when weather/time changes. It costs a frame's
    // worth of GPU time, and the sky changes slowly, so not too often.
    this.envTimer -= dt;
    if (this.envTimer <= 0 || this.env.preset !== this.lastPreset) {
      this.envTimer = 15;
      this.lastPreset = this.env.preset;
      this.renderer.updateEnvironment(this.skyScene);
    }
    this.scene.environmentIntensity = 0.55 * (1 - this.env.darkness() * 0.8);
    // Exposure adapts to darkness (eye adaptation)
    this.renderer.renderer.toneMappingExposure = 1.0 + this.env.darkness() * 0.9 + (this.sheltered ? 0.25 : 0);

    // Flashlight
    const on = this.inventory.flashlightOn && (playing || this.state === 'modal' || this.state === 'paused');
    this.flashlight.intensity = on ? 70 * (this.inventory.flashlightCharge < 15 ? 0.4 + Math.random() * 0.3 : 1) : 0;

    // Audio ambience
    const rl = this.world.riverListener(this.camera.position, this.player?.yaw ?? 0);
    const fireD = this.mission?.bush?.nearestFire(this.camera.position) ?? Infinity;
    this.audio.update(dt, {
      wind: this.env.w.wind + this.windBoost * 0.3,
      snow: this.env.w.snow,
      stove: this.mission?.stoveLit || fireD < 30 ? 1 : 0,
      sheltered: this.sheltered && playing,
      riverDistance: rl.distance,
      riverPan: rl.pan,
      stoveDistance: Math.min(this.mission?.stoveLit ? this.world.structures.stovePosition.distanceTo(this.camera.position) : Infinity, fireD),
      day: 1 - this.env.darkness(),
      stamina: this.survival.stamina,
      inGame: playing,
      musicLevel: this.state === 'menu' ? 0.5 : playing ? 0.18 : 0.3,
    });

    // Post-processing grade
    const gr = this.renderer.grade.uniforms;
    this.damageFlash = Math.max(0, this.damageFlash - dt * 0.8);
    gr.uDamage.value = this.damageFlash;
    const coldK = playing ? Math.max(0, (40 - this.survival.warmth) / 40) : 0;
    gr.uCold.value = coldK;
    gr.uLowHealth.value = playing ? Math.max(0, (35 - this.survival.health) / 35) : 0;
    gr.uSaturation.value = 0.92 - this.env.w.snow * 0.1;
    const frostK = playing ? Math.max(coldK, Math.max(0, (this.survival.frost - 40) / 60) * 0.8) : 0;
    gr.uFrost.value = frostK;
    this.hud.setFrostOverlay(this.renderer.usePost ? 0 : frostK);
    // Breath shows in freezing air (not in a heated room).
    const ex = this.env.exposure();
    const heatedRoom = this.sheltered && this.shelterName === 'cabin' && (this.mission?.stoveLit ?? false);
    const breathing = (playing || this.state === 'paused') && ex.airC < 3 && !heatedRoom && !this.settings.reducedMotion;
    const rate = this.player?.sprinting || this.survival.stamina < 40 ? 0.75 : 0.3;
    this.breath.update(dt, breathing, rate, this.env.hemi.color, Math.min(1.4, this.env.hemi.intensity));

    this.hud.setFps(this.settings.showFps, this.fpsText);
    if (this.hands.root.visible) this.hands.sync({ scene: this.scene, camera: this.camera, sun: this.env.sun, hemi: this.env.hemi }, dt, this.sheltered);
    // Re-bake the far billboards when the snow cover has grown (checked twice a second).
    if ((this.bakeCheck -= 1) <= 0) {
      this.bakeCheck = 30;
      this.world.farForest.bake(this.renderer.renderer);
    }
    this.renderer.render(shared.uTime.value);
    this.lastCpuMs = performance.now() - frameStart;
    this.input.endFrame();

    // FPS (after render so triangle/call counts cover the whole frame)
    this.fpsFrames++;
    this.fpsTime += dt;
    if (this.fpsTime > 0.5) {
      const info = this.renderer.renderer.info.render;
      this.fpsText = `${Math.round(this.fpsFrames / this.fpsTime)} fps · ${(info.triangles / 1e6).toFixed(2)}M tris · ${info.calls} calls · ${this.renderer.resolutionPct}% res`;
      this.fpsFrames = 0;
      this.fpsTime = 0;
    }
  }

  private updateMenuCamera() {
    // From the ridge meadow, out over the valley to the ranges in the north-west:
    // a slow drift sideways and a gentle pan (held still with reduced motion).
    const t = this.settings.reducedMotion ? 0 : shared.uTime.value;
    const m = landmark('meadow');
    const x = m.x - 10 + Math.sin(t * 0.035) * 6;
    const z = m.z + 4 + Math.sin(t * 0.023 + 1) * 2;
    const y = this.world.hf.height(x, z) + 2.4 + Math.sin(t * 0.05) * 0.25;
    this.camera.position.set(x, y, z);
    const a = -2.35 + Math.sin(t * 0.021) * 0.16; // bearing of the view, radians
    this.camera.lookAt(x + Math.cos(a) * 1000, y + 70, z + Math.sin(a) * 1000);
  }

  private updatePlaying(dt: number) {
    const s = this.settings;
    const inv = this.inventory;
    const surv = this.survival;
    const hunt = this.mission?.hunt;
    // Pinned under the bear: no walking away. Aiming: no sprinting.
    const pinned = (this.mission?.wild?.pinned ?? false) || !!this.mission?.bush?.felling;
    this.player.down = !!this.mission?.wild?.downed;
    this.player.lookScale = hunt ? hunt.lookScale(s.fov) : 1;
    this.player.update(dt, this.input, { speedMul: pinned ? 0 : surv.speedMultiplier(inv.overloaded(), this.deepSnow, inv.load()), canSprint: surv.canSprint() && !pinned && (hunt?.aim ?? 0) < 0.2 }, { sensitivity: s.mouseSensitivity, invertY: s.invertY, reducedMotion: s.reducedMotion, headBob: s.headBob });
    hunt?.update(dt);
    this.player.applyCamera(this.camera);
    const fov = hunt ? hunt.fov(s.fov) : s.fov;
    if (Math.abs(this.camera.fov - fov) > 1e-3) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
    this.hud.setScope(hunt?.scopeView ?? 0);
    // Shelter / stove / deep snow
    const p = this.player.position;
    const inside = this.world.structures.shelters.find((sh) => {
      const c = Math.cos(sh.ry);
      const sn = Math.sin(sh.ry);
      const dx = p.x - sh.x;
      const dz = p.z - sh.z;
      const lx = dx * c - dz * sn;
      const lz = dx * sn + dz * c;
      return Math.abs(lx) < sh.hx && Math.abs(lz) < sh.hz && p.y > sh.y0 - 0.5 && p.y < sh.y1;
    });
    this.sheltered = !!inside;
    this.shelterName = inside?.name ?? '';
    const stoveLit = this.mission?.stoveLit ?? false;
    this.nearStove = stoveLit && this.world.structures.stovePosition.distanceTo(p) < 2.6;
    const td = trailDistance(p.x, p.z);
    const inClearing = LANDMARKS.some((l) => l.clearRadius > 0 && Math.hypot(p.x - l.x, p.z - l.z) < l.clearRadius * 0.8);
    const onTrail = !!td.trail && td.d < td.trail.width * 0.5 + 0.9;
    this.deepSnow = !this.sheltered && !onTrail && !inClearing && !this.player.platformTag && this.player.waterDepth < 0.05;
    this.env.snowfall.mesh.visible = this.env.snowfall.mesh.visible && !this.sheltered;
    // Interactions
    this.interactions.update(this.camera);
    const cur = this.interactions.current;
    this.hud.setPrompt(cur ? cur.prompt() : null);
    // E: an interaction in focus comes first; otherwise E uses the item in hand
    // (fires the rifle, drinks, eats...). One press does one of the two, never both.
    // Knocked down by an animal, E is left for fighting back (Wildlife).
    if (!this.mission?.wild?.downed && this.input.consume('KeyE')) {
      if (cur) this.interactions.interact();
      else this.useHeld();
    }
    // Systems
    inv.update(dt);
    const ex = this.env.exposure();
    surv.update({
      dt,
      moving: this.player.moving,
      sprinting: this.player.sprinting,
      waterDepth: this.player.waterDepth,
      deepSnow: this.deepSnow,
      sheltered: this.sheltered,
      heated: this.shelterName === 'cabin' ? this.mission?.cabinHeat ?? 0 : 0,
      nearStove: this.nearStove,
      campfire: this.sheltered ? 0 : this.mission?.bush?.heatAt(p) ?? 0,
      blanket: inv.blanketActive > 0,
      handwarmer: inv.handwarmerActive > 0,
      insulation: inv.insulation(),
      hat: inv.wearing('hat'),
      hands: inv.handwear(),
      shell: inv.wearing('parka'),
      coSource: this.mission?.coSource(this.shelterName) ?? 0,
      exposure: ex,
      overloaded: inv.overloaded(),
    });
    this.mission?.update(dt);
    // Route sampling
    this.routeTimer -= dt;
    if (this.routeTimer <= 0) {
      this.routeTimer = 1.5;
      this.route.push({ x: +p.x.toFixed(1), z: +p.z.toFixed(1), t: +this.realSeconds.toFixed(1) });
    }
    // HUD
    this.updateHotbar();
    this.updateHands(dt);
    this.hud.setVitals({ health: surv.health, warmth: surv.warmth, wetness: surv.wetness, energy: surv.energy, hydration: surv.hydration, stamina: surv.stamina, frost: surv.frost });
    this.hud.setClock(this.env.clock(), `${this.env.condition()}${this.sheltered ? ' · indoors' : ''}`);
    this.hud.setTemperature(
      this.sheltered ? Math.round(surv.effectiveC) : Math.round(ex.airC),
      this.sheltered ? null : Math.round(ex.windChillC),
      Math.round(Survival.effectiveInsulation(inv.insulation(), surv.wetness, inv.blanketActive > 0) * 100),
    );
    this.hud.setCompass(this.compassUp && inv.has('compass'), this.player.heading());
  }

  /** Rotor-wash dust and leaves under a hovering/landing helicopter. */
  emitWash(at: THREE.Vector3, rate: number) {
    const gy = this.world.hf.height(at.x, at.z);
    if (at.y - gy < 25) this.wash.emit(at.x, at.z, gy, rate * (1 - (at.y - gy) / 25));
  }
}

/** Dust and leaf particles blown outward by the rotor wash. */
class RotorWash {
  readonly points: THREE.Points;
  private pos: Float32Array;
  private vel: Float32Array;
  private life: Float32Array;
  private next = 0;
  private rng = new Random(77);
  constructor(private n = 600) {
    this.pos = new Float32Array(n * 3);
    this.vel = new Float32Array(n * 3);
    this.life = new Float32Array(n);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    const colors = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const leaf = this.rng.chance(0.4);
      colors.set(leaf ? [0.32, 0.26, 0.12] : [0.45, 0.4, 0.33], i * 3);
      this.pos[i * 3 + 1] = -9999;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    this.points = new THREE.Points(geo, new THREE.PointsMaterial({ size: 0.025, vertexColors: true, transparent: true, opacity: 0.75, depthWrite: false }));
    this.points.frustumCulled = false;
  }
  emit(x: number, z: number, groundY: number, count: number) {
    for (let k = 0; k < count; k++) {
      const i = this.next;
      this.next = (this.next + 1) % this.n;
      const a = this.rng.range(0, Math.PI * 2);
      const r = this.rng.range(1, 6);
      this.pos[i * 3] = x + Math.cos(a) * r;
      this.pos[i * 3 + 1] = groundY + 0.1;
      this.pos[i * 3 + 2] = z + Math.sin(a) * r;
      const sp = this.rng.range(4, 10);
      this.vel[i * 3] = Math.cos(a) * sp;
      this.vel[i * 3 + 1] = this.rng.range(0.5, 3);
      this.vel[i * 3 + 2] = Math.sin(a) * sp;
      this.life[i] = this.rng.range(1.5, 3);
    }
  }
  update(dt: number) {
    for (let i = 0; i < this.n; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      this.vel[i * 3 + 1] -= 2.5 * dt;
      this.vel[i * 3] *= 1 - dt * 0.8;
      this.vel[i * 3 + 2] *= 1 - dt * 0.8;
      this.pos[i * 3] += this.vel[i * 3] * dt;
      this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt;
      this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      if (this.life[i] <= 0) this.pos[i * 3 + 1] = -9999;
    }
    (this.points.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }
}
