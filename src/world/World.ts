/**
 * World assembly: terrain, forest, ground cover, river, structures, distant
 * mountains and sky for a given seed. Owns the collision world.
 */
import * as THREE from 'three';
import type { Assets } from '../core/Assets';
import { HeightField, buildTerrainGeometry } from './Terrain';
import { createTerrainMaterial, controlTexture } from './TerrainMaterial';
import { Forest, type TreeInstance } from './Forest';
import { GroundCover } from './GroundCover';
import { River } from './River';
import { Structures } from './Structures';
import { buildFarTerrain, type FarTerrain } from './FarTerrain';
import { FarForest } from './FarForest';
import { CollisionWorld, type Circle } from '../physics/Collision';
import { riverLevel, riverSignedDistance, riverX, LANDMARKS, landmark, TERRAIN_HALF } from './Layout';
import { Airspace, type Obstacle } from './Airspace';
import type { GraphicsSettings } from '../core/Settings';

export type ProgressFn = (fraction: number, label: string) => void;

export class World {
  readonly group = new THREE.Group();
  hf!: HeightField;
  forest!: Forest;
  ground!: GroundCover;
  river!: River;
  structures!: Structures;
  /** Terrain, tree tops and the relay tower, for the helicopter's flight paths. */
  airspace!: Airspace;
  readonly collision = new CollisionWorld();
  /** Trunk collider of each standing tree (for felling). */
  private treeColliders = new Map<TreeInstance, Circle>();
  private terrain!: THREE.Mesh;
  far!: FarTerrain;
  farForest!: FarForest;
  /** Extra river level from rainfall (m). */
  riverRise = 0;

  constructor(readonly seed: number) {}

  async build(assets: Assets, gfx: GraphicsSettings, progress: ProgressFn) {
    const step = async (f: number, label: string) => {
      progress(f, label);
      await new Promise((r) => setTimeout(r, 0));
    };
    await step(0.05, 'Shaping terrain');
    this.hf = new HeightField(this.seed);
    await step(0.2, 'Growing forest');
    this.forest = new Forest(this.hf, this.seed, gfx.vegetationDensity);
    await step(0.3, 'Loading ground materials');
    const sets = ['forest_leaves_04', 'mossy_rock', 'mud_forest', 'rock_face_03', 'river_small_rocks', 'forest_ground_04'];
    const arrays = await assets.terrainArrays(sets);
    const terrainGeo = buildTerrainGeometry(this.hf, gfx.preset === 'low' ? 2 : 1.25, (x, z) => this.forest.aoAt(x, z));
    const mat = createTerrainMaterial(arrays.albedo, arrays.normal, controlTexture(this.hf.control, this.hf.controlSize), this.hf.half);
    this.terrain = new THREE.Mesh(terrainGeo, mat);
    this.terrain.receiveShadow = true;
    this.terrain.name = 'terrain';
    this.group.add(this.terrain);
    await step(0.45, 'Building trees');
    await this.forest.build(assets);
    this.forest.setRenderDistance(gfx.renderDistance);
    for (const t of this.forest.trees) {
      // Knee-high seedlings are stepped over; every real stem blocks.
      if (t.height < 2.5) continue;
      this.treeColliders.set(t, this.collision.addCircle(t.x, t.z, Math.max(0.12, t.radius), t.y - 2, t.y + t.height, 'tree'));
    }
    this.group.add(this.forest.group);
    await step(0.6, 'Scattering undergrowth');
    this.ground = new GroundCover(this.hf, this.forest, this.collision, this.seed, gfx.vegetationDensity);
    await this.ground.build(assets);
    this.group.add(this.ground.group);
    await step(0.75, 'Raising structures');
    this.structures = new Structures(this.hf, this.collision);
    await this.structures.build(assets);
    this.group.add(this.structures.group);
    const tower = landmark('tower');
    const obstacles: Obstacle[] = this.forest.trees.map((t) => ({ x: t.x, z: t.z, top: t.y + t.height }));
    obstacles.push({ x: tower.x, z: tower.z, top: this.hf.height(tower.x, tower.z) + 31 }); // mast 24 m + beacon
    this.airspace = new Airspace((x, z) => this.hf.height(x, z), obstacles);
    await step(0.85, 'Raising the far ranges');
    this.far = buildFarTerrain(this.seed, (x, z) => this.hf.height(x, z), gfx.preset === 'low' ? 'low' : gfx.preset === 'medium' ? 'medium' : 'high');
    this.group.add(this.far.mesh);
    // Billboards reach about 5.5× the render distance (1 km on low, 1.9 km on high).
    const farRange = Math.min(2400, Math.max(900, gfx.renderDistance * 5.5));
    this.farForest = new FarForest(this.forest, this.far, this.seed, farRange, gfx.vegetationDensity, gfx.renderDistance);
    this.far.setForestRange(farRange);
    this.group.add(this.farForest.mesh);
    await step(0.9, 'Filling the river');
    this.river = new River(this.hf, this.seed, (x, z) => this.groundHeight(x, z), 900);
    this.group.add(this.river.mesh);
    await step(0.95, 'Final touches');
  }

  /** Ground height anywhere: the detailed terrain inside its square, the far terrain outside. */
  groundHeight(x: number, z: number): number {
    if (Math.abs(x) <= TERRAIN_HALF && Math.abs(z) <= TERRAIN_HALF) return this.hf.height(x, z);
    return this.far.heightAt(x, z);
  }

  /** Cut a tree down: stop drawing it and remove its trunk collider. */
  fellTree(t: TreeInstance) {
    t.felled = true;
    const c = this.treeColliders.get(t);
    if (c) {
      c.yMin = 1e9;
      c.yMax = -1e9;
    }
    this.forest.update(this.forest.lastCamera, true);
  }

  setRenderDistance(d: number) {
    this.forest.setRenderDistance(d);
    this.forest.update(new THREE.Vector3(1e9, 0, 0), true);
  }

  update(cam: THREE.Vector3, dt: number, rain: number) {
    this.forest.update(cam);
    this.ground.update(cam);
    // Rain slowly raises the river; it recedes when rain stops.
    const target = rain * 0.3;
    this.riverRise += (target - this.riverRise) * Math.min(1, dt * (target > this.riverRise ? 0.01 : 0.004));
    this.river.mesh.position.y = this.riverRise;
    this.river.uniforms.uRain.value = rain;
  }

  /** Water surface at (x,z) including rain rise, or null. */
  waterLevel(x: number, z: number): number | null {
    const w = this.hf.water(x, z);
    return w === null ? null : w + this.riverRise;
  }

  /** Distance to river centerline and stereo pan for audio. */
  riverListener(pos: THREE.Vector3, yaw: number): { distance: number; pan: number } {
    const sd = riverSignedDistance(pos.x, pos.z);
    const rx = riverX(pos.z);
    const dx = rx - pos.x;
    const right = new THREE.Vector2(Math.cos(yaw), -Math.sin(yaw));
    const dir = new THREE.Vector2(dx, 0).normalize();
    const pan = Math.abs(dx) < 0.5 ? 0 : right.dot(dir);
    return { distance: Math.max(0, Math.abs(sd) - 6) + Math.max(0, pos.y - riverLevel(pos.z) - 3) * 0.3, pan };
  }

  /** Name of the nearest landmark (for decision context). */
  nearestLandmark(x: number, z: number): string {
    let best = 'the backcountry';
    let bd = Infinity;
    for (const l of LANDMARKS) {
      const d = Math.hypot(x - l.x, z - l.z);
      if (d < bd) {
        bd = d;
        best = l.name;
      }
    }
    return bd < 45 ? best : `the backcountry (${Math.round(bd)} m from ${best})`;
  }

  dispose() {
    this.forest.dispose();
    this.ground.dispose();
    this.river.dispose();
    this.structures.dispose();
    this.terrain.geometry.dispose();
    this.far.mesh.geometry.dispose();
    (this.far.mesh.material as THREE.Material).dispose();
    this.farForest.dispose();
  }
}
