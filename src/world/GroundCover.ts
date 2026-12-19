/**
 * Ground dressing for the snowbound valley: boulders, fallen logs, stumps,
 * dead branches, willow thickets and dry tussock grass poking through the
 * snow. Uses CC0 photogrammetry models where available and procedural meshes
 * elsewhere.
 */
import * as THREE from 'three';
import { Random } from '../core/Random';
import { Noise2D, smoothstep } from '../core/Noise';
import type { Assets } from '../core/Assets';
import type { HeightField } from './Terrain';
import type { Forest } from './Forest';
import type { CollisionWorld } from '../physics/Collision';
import { LANDMARKS, WORLD_HALF, riverHalfWidth, riverSignedDistance, trailDistance } from './Layout';
import { InstancedScatter, extractMeshes, groundGeometry, type ScatterInstance, type ScatterPart } from '../rendering/InstancedScatter';
import { addWetness, addWind } from '../rendering/Shared';
import { bareTwigTexture, grassTexture } from '../rendering/ProceduralTextures';

export class GroundCover {
  readonly group = new THREE.Group();
  readonly scatters: InstancedScatter[] = [];
  private disposables: { dispose(): void }[] = [];

  constructor(private hf: HeightField, private forest: Forest, private collision: CollisionWorld, private seed: number, private density: number) {}

  /** True if a prop may be placed here (not on trails, in clearings or the channel). */
  private free(x: number, z: number, opts: { trail?: number; clearing?: number; river?: number } = {}): boolean {
    if (Math.abs(x) > this.hf.half - 4 || Math.abs(z) > this.hf.half - 4) return false;
    const rd = Math.abs(riverSignedDistance(x, z));
    if (rd < riverHalfWidth(z) + (opts.river ?? 1.5)) return false;
    for (const l of LANDMARKS) {
      if (l.clearRadius > 0 && Math.hypot(x - l.x, z - l.z) < l.clearRadius * (opts.clearing ?? 0.9)) return false;
    }
    if (Math.abs(x) < WORLD_HALF + 15 && Math.abs(z) < WORLD_HALF + 15) {
      const td = trailDistance(x, z);
      if (td.trail && td.d < td.trail.width * 0.5 + (opts.trail ?? 0.8)) return false;
    }
    return true;
  }

  private tilt(inst: ScatterInstance, follow = 0.7) {
    const n = this.hf.normal(inst.x, inst.z);
    inst.tiltX = Math.atan2(n.z, n.y) * follow;
    inst.tiltZ = -Math.atan2(n.x, n.y) * follow;
  }

  async build(assets: Assets) {
    const rng = new Random(this.seed ^ 0x2545f491);
    const nz = new Noise2D(this.seed ^ 0x68e31da4);
    // Winter: sword ferns lie flat under the snow, so the fern model is not loaded at all.
    const fern = null as Awaited<ReturnType<Assets['gltf']>>;
    // Exposed roots are buried too, so the (6 MB) root model is not loaded either.
    const [rocks1, rocks2, rock07, stump, deadTrunk, branches] = await Promise.all([
      assets.gltf('rock_moss_set_01'), assets.gltf('rock_moss_set_02'), assets.gltf('rock_07'),
      assets.gltf('tree_stump_01'), assets.gltf('dead_tree_trunk'), assets.gltf('dry_branches_medium_01'),
    ]);

    /* ---------------- Ferns (sword fern) */
    if (fern) {
      const parts = extractMeshes(fern.scene);
      // The fern model contains several plants; each becomes a variant.
      const variants: ScatterPart[][] = parts.map((p) => {
        const mat = (p.material as THREE.MeshStandardMaterial).clone();
        mat.side = THREE.DoubleSide;
        addWind(mat, { height: 1.0, amount: 0.12, flutter: 0 });
        addWetness(mat, 0.3);
        return [{ geometry: groundGeometry(p.geometry, 0.05), material: mat }];
      });
      const inst: ScatterInstance[] = [];
      const count = Math.floor(26000 * this.density);
      for (let i = 0; i < count * 3 && inst.length < count; i++) {
        const x = rng.range(-222, 222);
        const z = rng.range(-222, 222);
        const c = nz.fbm(x / 22, z / 22, 3);
        if (c < -0.25 + rng.range(-0.15, 0.15)) continue;
        if (!this.free(x, z, { trail: 0.4, clearing: 0.75, river: 2.5 })) continue;
        if (this.hf.slope(x, z) > 0.7) continue;
        // Sword ferns stand roughly 0.6–1.4 m tall; the scanned plant is ~0.4 m.
        const s: ScatterInstance = { x, y: this.hf.height(x, z), z, rotY: rng.range(0, 6.28), scale: rng.range(1.8, 3.4), variant: rng.int(0, variants.length - 1) };
        this.tilt(s, 0.5);
        inst.push(s);
      }
      this.add(new InstancedScatter(variants, inst, 50 + 25 * this.density, { castShadow: false, name: 'ferns' }));
    }

    /* ---------------- Mossy boulders */
    const rockParts: { geometry: THREE.BufferGeometry; material: THREE.Material; size: number }[] = [];
    for (const g of [rocks1, rocks2, rock07]) {
      if (!g) continue;
      for (const p of extractMeshes(g.scene)) {
        const geo = groundGeometry(p.geometry, 0);
        const b = geo.boundingBox!;
        const size = Math.max(b.max.x - b.min.x, b.max.z - b.min.z);
        if (size < 0.05) continue;
        // normalize to 1 m footprint so scale = meters
        geo.scale(1 / size, 1 / size, 1 / size);
        geo.computeBoundingBox();
        const sink = (geo.boundingBox!.max.y - geo.boundingBox!.min.y) * 0.18;
        geo.translate(0, -sink, 0);
        geo.computeBoundingSphere();
        const mat = p.material as THREE.MeshStandardMaterial;
        addWetness(mat, 0.6);
        rockParts.push({ geometry: geo, material: mat, size: 1 });
      }
    }
    if (rockParts.length) {
      const variants: ScatterPart[][] = rockParts.map((r) => [{ geometry: r.geometry, material: r.material }]);
      const inst: ScatterInstance[] = [];
      const count = Math.floor(900 * Math.max(0.6, this.density));
      for (let i = 0; i < count * 4 && inst.length < count; i++) {
        const x = rng.range(-this.hf.half + 5, this.hf.half - 5);
        const z = rng.range(-this.hf.half + 5, this.hf.half - 5);
        const inRiver = Math.abs(riverSignedDistance(x, z)) < riverHalfWidth(z) + 2;
        const steep = this.hf.slope(x, z);
        const p = 0.25 + steep * 0.8 + (inRiver ? 0.4 : 0) + nz.noise(x / 40, z / 40) * 0.25;
        if (rng.next() > p) continue;
        if (!inRiver && !this.free(x, z, { trail: 1.2, clearing: 0.7, river: -2 })) continue;
        const big = rng.chance(0.18);
        let scale = big ? rng.range(2.2, 5.5) : rng.range(0.35, 1.6);
        if (inRiver) scale = rng.range(0.5, 1.8);
        // Keep the ford crossing passable: only small stones there.
        if (inRiver && Math.abs(z - 140) < 14) scale = Math.min(scale, 0.6);
        const s: ScatterInstance = { x, y: this.hf.height(x, z), z, rotY: rng.range(0, 6.28), scale, sy: rng.range(0.7, 1.2), variant: rng.int(0, variants.length - 1) };
        if (!big) this.tilt(s, 0.6);
        inst.push(s);
        if (scale > 0.9) this.collision.addCircle(x, z, scale * 0.42, s.y - 1, s.y + scale * 0.8, 'rock');
      }
      this.add(new InstancedScatter(variants, inst, 190, { castShadow: true, name: 'rocks' }));
    }

    /* ---------------- Fallen logs (procedural, mossy) */
    const bark = await assets.pbr('bark_brown_02');
    const logMat = new THREE.MeshStandardMaterial({ map: bark.map, normalMap: bark.normalMap, roughnessMap: bark.armMap, color: 0xb8ab98, roughness: 1, metalness: 0 });
    logMat.onBeforeCompile = (s) => {
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nvarying float vUp;')
        .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\n vec3 wn = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal); vUp = wn.y;');
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vUp;')
        .replace('#include <map_fragment>', '#include <map_fragment>\n float moss = smoothstep(0.15, 0.65, vUp + (diffuseColor.g - 0.3));\n diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.16, 0.22, 0.07) * (0.7 + diffuseColor.r), moss * 0.85);');
    };
    logMat.customProgramCacheKey = () => 'mossy-log';
    addWetness(logMat, 0.5);
    const logGeo = new THREE.CylinderGeometry(1, 1, 1, 12, 6, false);
    logGeo.rotateZ(Math.PI / 2);
    {
      // knobbly surface
      const pos = logGeo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const y = pos.getY(i);
        const z = pos.getZ(i);
        const k = 1 + 0.06 * Math.sin(x * 11 + z * 5) + 0.05 * Math.sin(y * 9 + x * 3);
        pos.setXYZ(i, x, y * k, z * k);
      }
      const uv = logGeo.attributes.uv as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 3, uv.getY(i) * 4);
      logGeo.computeVertexNormals();
    }
    const logInst: ScatterInstance[] = [];
    const logCount = Math.floor(170 * Math.max(0.6, this.density));
    for (let i = 0; i < logCount * 5 && logInst.length < logCount; i++) {
      const x = rng.range(-this.hf.half + 8, this.hf.half - 8);
      const z = rng.range(-this.hf.half + 8, this.hf.half - 8);
      const len = rng.range(6, 18);
      const r = rng.range(0.25, 0.75);
      const rot = rng.range(0, Math.PI);
      const ex = Math.cos(rot) * len * 0.5;
      const ez = -Math.sin(rot) * len * 0.5;
      // Every point along the log must be free
      let ok = true;
      for (let t = -1; t <= 1; t += 0.25) if (!this.free(x + ex * t, z + ez * t, { trail: 1.6, clearing: 1.05, river: 2 })) ok = false;
      if (!ok) continue;
      const y0 = this.hf.height(x - ex, z - ez);
      const y1 = this.hf.height(x + ex, z + ez);
      const ym = Math.max(this.hf.height(x, z), (y0 + y1) / 2);
      const inst: ScatterInstance = { x, y: ym + r * 0.55, z, rotY: rot, scale: 1, variant: 0, tiltZ: Math.atan2(y1 - y0, len) };
      (inst as any).len = len;
      (inst as any).r = r;
      logInst.push(inst);
      // Collision: chain of circles along the log (small logs can be stepped over)
      if (r > 0.38) {
        const n = Math.ceil(len / (r * 1.4));
        for (let k = 0; k <= n; k++) {
          const t = -1 + (2 * k) / n;
          this.collision.addCircle(x + ex * t, z + ez * t, r * 0.95, ym - 1, ym + r * 1.6, 'log');
        }
      }
    }
    // Logs need non-uniform scale; use a dedicated instanced mesh.
    if (logInst.length) {
      const im = new THREE.InstancedMesh(logGeo, logMat, logInst.length);
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      logInst.forEach((l, i) => {
        q.setFromEuler(new THREE.Euler(rng.range(0, 6), l.rotY, l.tiltZ ?? 0, 'YZX'));
        m.compose(new THREE.Vector3(l.x, l.y, l.z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, l.rotY, l.tiltZ ?? 0, 'YZX')).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), rng.range(0, 6))), new THREE.Vector3((l as any).len, (l as any).r, (l as any).r));
        im.setMatrixAt(i, m);
      });
      im.castShadow = true;
      im.receiveShadow = true;
      im.computeBoundingSphere();
      this.group.add(im);
      this.disposables.push(im);
    }

    /* ---------------- Stumps, dead trunks, roots, branches */
    const propScatter = (gltfs: (typeof stump)[], count: number, scale: [number, number], maxDist: number, collide: number, shadow: boolean, name: string) => {
      const parts: ScatterPart[][] = [];
      for (const g of gltfs) {
        if (!g) continue;
        const meshes = extractMeshes(g.scene);
        const group: ScatterPart[] = [];
        // merge transform into a single grounded frame for the whole model
        const box = new THREE.Box3();
        for (const p of meshes) {
          p.geometry.computeBoundingBox();
          box.union(p.geometry.boundingBox!);
        }
        for (const p of meshes) {
          p.geometry.translate(-(box.min.x + box.max.x) / 2, -box.min.y - 0.05, -(box.min.z + box.max.z) / 2);
          const mat = p.material as THREE.MeshStandardMaterial;
          addWetness(mat, 0.5);
          group.push({ geometry: p.geometry, material: mat });
        }
        parts.push(group);
      }
      if (!parts.length) return;
      const inst: ScatterInstance[] = [];
      for (let i = 0; i < count * 5 && inst.length < count; i++) {
        const x = rng.range(-this.hf.half + 6, this.hf.half - 6);
        const z = rng.range(-this.hf.half + 6, this.hf.half - 6);
        if (!this.free(x, z, { trail: 1.2, clearing: 0.9, river: 2 })) continue;
        const s: ScatterInstance = { x, y: this.hf.height(x, z), z, rotY: rng.range(0, 6.28), scale: rng.range(scale[0], scale[1]), variant: rng.int(0, parts.length - 1) };
        inst.push(s);
        if (collide > 0) this.collision.addCircle(x, z, collide * s.scale, s.y - 1, s.y + 2, name);
      }
      this.add(new InstancedScatter(parts, inst, maxDist, { castShadow: shadow, name }));
    };
    propScatter([stump], Math.floor(90 * this.density), [0.9, 1.4], 140, 0.45, true, 'stumps');
    propScatter([deadTrunk], 24, [0.9, 1.3], 200, 0.5, true, 'deadtrunks');
    propScatter([branches], Math.floor(500 * this.density), [0.7, 1.3], 60, 0, false, 'branches');

    /* ---------------- Grass in clearings and along the river */
    const gtex = grassTexture(this.seed + 9);
    // Winter: dry, straw-colored grass tips poking through the snow in clearings.
    const gmat = new THREE.MeshStandardMaterial({ map: gtex, alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.95 });
    gmat.userData.noSnow = true;
    // The grass texture is painted green; remap its brightness to pale winter straw.
    gmat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        { float lum = dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11));
          diffuseColor.rgb = mix(vec3(0.42, 0.33, 0.2), vec3(0.86, 0.74, 0.5), clamp(lum * 2.2, 0.0, 1.0)); }`,
      );
    };
    gmat.customProgramCacheKey = () => 'winter-straw';
    addWind(gmat, { height: 0.8, amount: 0.25 });
    const gGeo = new THREE.BufferGeometry();
    {
      const a = new THREE.PlaneGeometry(1, 0.8, 1, 2);
      a.translate(0, 0.4, 0);
      const b = a.clone().rotateY(Math.PI / 2);
      const c = a.clone().rotateY(Math.PI / 4);
      const merged = [a, b, c].map((g) => g.toNonIndexed());
      const pos: number[] = [];
      const uv: number[] = [];
      const nrm: number[] = [];
      for (const g of merged) {
        pos.push(...(g.attributes.position.array as Float32Array));
        uv.push(...(g.attributes.uv.array as Float32Array));
        for (let i = 0; i < g.attributes.position.count; i++) nrm.push(0, 1, 0);
      }
      gGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      gGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      gGeo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    }
    const gInst: ScatterInstance[] = [];
    const gCount = Math.floor(8000 * this.density);
    for (let i = 0; i < gCount * 4 && gInst.length < gCount; i++) {
      const x = rng.range(-215, 215);
      const z = rng.range(-215, 215);
      const [trail, , gravel, clearing] = this.hf.control01(x, z);
      const rd = Math.abs(riverSignedDistance(x, z));
      if (rd < riverHalfWidth(z) + 0.6) continue;
      // Tussocks: clearings, riverbanks and the open muskeg between the trees.
      const open = smoothstep(0.9, 0.99, this.forest.aoAt(x, z)) * 0.3;
      const want = clearing * 0.9 + gravel * 0.35 + (1 - smoothstep(0, 3, rd - riverHalfWidth(z))) * 0.3 + open - trail * 1.2;
      if (rng.next() > want) continue;
      gInst.push({ x, y: this.hf.height(x, z) - 0.12, z, rotY: rng.range(0, 6.28), scale: rng.range(0.4, 0.9), variant: 0 });
    }
    this.add(new InstancedScatter([[{ geometry: gGeo, material: gmat }]], gInst, 55, { castShadow: false, name: 'grass' }));

    /* ---------------- Willow thickets: red-brown winter stems above the snow */
    const wtex = bareTwigTexture(this.seed + 21, 18, 26, 26);
    this.disposables.push(wtex);
    const wmat = new THREE.MeshStandardMaterial({ map: wtex, alphaTest: 0.38, side: THREE.DoubleSide, roughness: 0.9, alphaToCoverage: true });
    wmat.userData.noSnow = true;
    addWind(wmat, { height: 2, amount: 0.35 });
    const wGeo = new THREE.BufferGeometry();
    {
      // Three crossed vertical cards; the texture's branch runs from the snow upward.
      const pos: number[] = [];
      const uv: number[] = [];
      const nrm: number[] = [];
      for (let k = 0; k < 3; k++) {
        const a = (k / 3) * Math.PI + 0.3;
        const cx = Math.cos(a) * 0.6;
        const cz = Math.sin(a) * 0.6;
        const quad = [
          [-cx, 0, -cz, 0, 0], [cx, 0, cz, 0, 1], [cx, 1.9, cz, 1, 1],
          [-cx, 0, -cz, 0, 0], [cx, 1.9, cz, 1, 1], [-cx, 1.9, -cz, 1, 0],
        ];
        for (const [x, y, z, u, v] of quad) {
          pos.push(x, y - 0.25, z);
          uv.push(u, v);
          nrm.push(0, 1, 0);
        }
      }
      wGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      wGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      wGeo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    }
    const wInst: ScatterInstance[] = [];
    const wCount = Math.floor(1600 * this.density);
    for (let i = 0; i < wCount * 6 && wInst.length < wCount; i++) {
      const x = rng.range(-this.hf.half + 6, this.hf.half - 6);
      const z = rng.range(-this.hf.half + 6, this.hf.half - 6);
      const bank = Math.abs(riverSignedDistance(x, z)) - riverHalfWidth(z);
      const riparian = 1 - smoothstep(2, 30, bank);
      const open = smoothstep(0.9, 0.99, this.forest.aoAt(x, z));
      const clump = nz.fbm(x / 18 + 3, z / 18, 2);
      if (rng.next() > (riparian * 0.8 + open * 0.25) * smoothstep(-0.15, 0.2, clump)) continue;
      if (!this.free(x, z, { trail: 1.0, clearing: 0.85, river: 1.2 })) continue;
      wInst.push({ x, y: this.hf.height(x, z), z, rotY: rng.range(0, 6.28), scale: rng.range(0.6, 1.4), sy: rng.range(0.7, 1.3), variant: 0 });
    }
    this.add(new InstancedScatter([[{ geometry: wGeo, material: wmat }]], wInst, 120, { castShadow: false, name: 'willow' }));

    /* ---------------- Mushrooms near logs and stumps */
    const mush = this.mushroomGeometry();
    const mmat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 });
    addWetness(mmat, 0.4);
    const mInst: ScatterInstance[] = [];
    for (const l of logInst) {
      if (!rng.chance(0.5)) continue;
      const n = rng.int(3, 9);
      for (let k = 0; k < n; k++) {
        const t = rng.range(-0.45, 0.45) * (l as any).len;
        const side = rng.chance(0.5) ? 1 : -1;
        const off = ((l as any).r + rng.range(0.05, 0.35)) * side;
        const x = l.x + Math.cos(l.rotY) * t + Math.sin(l.rotY) * off;
        const z = l.z - Math.sin(l.rotY) * t + Math.cos(l.rotY) * off;
        mInst.push({ x, y: this.hf.height(x, z) - 0.01, z, rotY: rng.range(0, 6.28), scale: rng.range(0.6, 1.4), variant: 0 });
      }
    }
    // Winter: no mushrooms (kept in code for the shared generator, never added).
    void mush;
    void mInst;
    void this.forest;
  }

  private mushroomGeometry(): THREE.BufferGeometry {
    const stemPts = [new THREE.Vector2(0.012, 0), new THREE.Vector2(0.01, 0.05), new THREE.Vector2(0.009, 0.075)];
    const capPts = [new THREE.Vector2(0.0, 0.1), new THREE.Vector2(0.025, 0.098), new THREE.Vector2(0.042, 0.085), new THREE.Vector2(0.05, 0.07), new THREE.Vector2(0.03, 0.072), new THREE.Vector2(0.0, 0.075)];
    const stem = new THREE.LatheGeometry(stemPts, 6).toNonIndexed();
    const cap = new THREE.LatheGeometry(capPts, 8).toNonIndexed();
    const color = (g: THREE.BufferGeometry, c: THREE.Color) => {
      const arr = new Float32Array(g.attributes.position.count * 3);
      for (let i = 0; i < g.attributes.position.count; i++) c.toArray(arr, i * 3);
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    };
    color(stem, new THREE.Color(0xd9cdb0));
    color(cap, new THREE.Color(0x8a5a32));
    const pos = [...(stem.attributes.position.array as Float32Array), ...(cap.attributes.position.array as Float32Array)];
    const col = [...(stem.attributes.color.array as Float32Array), ...(cap.attributes.color.array as Float32Array)];
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.computeVertexNormals();
    return g;
  }

  private add(s: InstancedScatter) {
    this.scatters.push(s);
    this.group.add(s.group);
  }

  update(cam: THREE.Vector3) {
    for (const s of this.scatters) s.update(cam);
  }

  dispose() {
    for (const s of this.scatters) s.dispose();
    for (const d of this.disposables) d.dispose();
  }
}
