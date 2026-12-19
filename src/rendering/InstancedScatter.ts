/**
 * Distance-culled instanced rendering for large numbers of small props
 * (ferns, rocks, grass). Instances beyond `maxDistance` from the camera are
 * skipped; the visible set is rebuilt when the camera moves a few meters.
 */
import * as THREE from 'three';

export interface ScatterInstance {
  x: number;
  y: number;
  z: number;
  rotY: number;
  scale: number;
  /** Optional tilt to follow the ground (radians about X and Z). */
  tiltX?: number;
  tiltZ?: number;
  sy?: number;
  variant: number;
}

export interface ScatterPart {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  depthMaterial?: THREE.Material;
}

export class InstancedScatter {
  readonly group = new THREE.Group();
  private meshes: THREE.InstancedMesh[][] = [];
  private byVariant: ScatterInstance[][] = [];
  private last = new THREE.Vector3(1e9, 0, 0);

  constructor(
    variants: ScatterPart[][],
    instances: ScatterInstance[],
    public maxDistance: number,
    opts: { castShadow?: boolean; receiveShadow?: boolean; name?: string } = {},
  ) {
    this.group.name = opts.name ?? 'scatter';
    variants.forEach((parts, vi) => {
      const list = instances.filter((i) => i.variant === vi);
      this.byVariant[vi] = list;
      this.meshes[vi] = parts.map((p) => {
        const im = new THREE.InstancedMesh(p.geometry, p.material, Math.max(1, list.length));
        im.count = 0;
        im.frustumCulled = false;
        im.castShadow = !!opts.castShadow;
        im.receiveShadow = opts.receiveShadow ?? true;
        if (p.depthMaterial) im.customDepthMaterial = p.depthMaterial;
        im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        this.group.add(im);
        return im;
      });
    });
  }

  get count(): number {
    return this.byVariant.reduce((a, l) => a + (l?.length ?? 0), 0);
  }

  update(cam: THREE.Vector3, force = false) {
    if (!force && cam.distanceToSquared(this.last) < 9) return;
    this.last.copy(cam);
    const md = this.maxDistance * this.maxDistance;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();
    this.byVariant.forEach((list, vi) => {
      const meshes = this.meshes[vi];
      let n = 0;
      for (const inst of list) {
        const dx = inst.x - cam.x;
        const dz = inst.z - cam.z;
        if (dx * dx + dz * dz > md) continue;
        e.set(inst.tiltX ?? 0, inst.rotY, inst.tiltZ ?? 0, 'YXZ');
        q.setFromEuler(e);
        s.set(inst.scale, inst.scale * (inst.sy ?? 1), inst.scale);
        p.set(inst.x, inst.y, inst.z);
        m.compose(p, q, s);
        for (const im of meshes) im.setMatrixAt(n, m);
        n++;
      }
      for (const im of meshes) {
        im.count = n;
        im.instanceMatrix.needsUpdate = true;
      }
    });
  }

  dispose() {
    for (const list of this.meshes) for (const im of list) im.dispose();
  }
}

/** Converts quantized/compressed attributes to float and bakes a matrix. */
export function bakeGeometry(src: THREE.BufferGeometry, matrix: THREE.Matrix4): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  for (const name of Object.keys(src.attributes)) {
    const a = src.attributes[name] as THREE.BufferAttribute;
    const arr = new Float32Array(a.count * a.itemSize);
    for (let i = 0; i < a.count; i++) {
      arr[i * a.itemSize] = a.getX(i);
      if (a.itemSize > 1) arr[i * a.itemSize + 1] = a.getY(i);
      if (a.itemSize > 2) arr[i * a.itemSize + 2] = a.getZ(i);
      if (a.itemSize > 3) arr[i * a.itemSize + 3] = a.getW(i);
    }
    g.setAttribute(name, new THREE.BufferAttribute(arr, a.itemSize));
  }
  if (src.index) g.setIndex(Array.from(src.index.array as ArrayLike<number>));
  g.applyMatrix4(matrix);
  if (!g.attributes.normal) g.computeVertexNormals();
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

/** Extracts every mesh of a glTF scene with world transforms baked in. */
export function extractMeshes(root: THREE.Object3D): { geometry: THREE.BufferGeometry; material: THREE.Material; name: string }[] {
  root.updateMatrixWorld(true);
  const out: { geometry: THREE.BufferGeometry; material: THREE.Material; name: string }[] = [];
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    out.push({ geometry: bakeGeometry(mesh.geometry, mesh.matrixWorld), material: mesh.material as THREE.Material, name: mesh.name });
  });
  return out;
}

/** Moves geometry so its bounding-box bottom center sits at the origin. */
export function groundGeometry(g: THREE.BufferGeometry, sink = 0): THREE.BufferGeometry {
  g.computeBoundingBox();
  const b = g.boundingBox!;
  g.translate(-(b.min.x + b.max.x) / 2, -b.min.y - sink, -(b.min.z + b.max.z) / 2);
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}
