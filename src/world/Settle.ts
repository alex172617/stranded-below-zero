import * as THREE from 'three';

const ray = new THREE.Raycaster();
const DOWN = new THREE.Vector3(0, -1, 0);
const origin = new THREE.Vector3();
const box = new THREE.Box3();
/**
 * Footprint sample points, as fractions of the bounding box: kept toward the
 * middle, since the corners of a rotated object's box are empty space beside it.
 */
const SAMPLES: [number, number][] = [[0.5, 0.5], [0.35, 0.35], [0.65, 0.35], [0.35, 0.65], [0.65, 0.65]];

function isPartOf(o: THREE.Object3D, root: THREE.Object3D) {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p === root) return true;
  return false;
}

/**
 * Moves a placed object up or down so it sits on what is under it, instead of
 * hovering above it or sinking into it.
 *
 * - `rest`: on the highest surface under its footprint: a crate, table, shelf,
 *   another item or the ground. For things set down on furniture.
 * - `sink`: on the lowest ground under its footprint, so no part of it hangs
 *   in the air on a slope; the uphill side sits in the snow.
 *
 * The object's parent must be unrotated and unscaled (a scene-level group).
 * Moves of more than `reach` metres are refused (something else is wrong).
 * Returns the vertical move applied.
 */
export function settle(
  obj: THREE.Object3D,
  ground: (x: number, z: number) => number,
  mode: 'rest' | 'sink',
  surfaces: THREE.Object3D[] = [],
  reach = 0.6,
): number {
  obj.updateWorldMatrix(true, true);
  // Placement runs before the first frame, when world matrices are not yet current.
  for (const sf of surfaces) sf.updateWorldMatrix(true, true);
  box.setFromObject(obj);
  if (box.isEmpty()) return 0;
  let target = mode === 'rest' ? -Infinity : Infinity;
  for (const [fx, fz] of SAMPLES) {
    const x = box.min.x + (box.max.x - box.min.x) * fx;
    const z = box.min.z + (box.max.z - box.min.z) * fz;
    let top = ground(x, z);
    if (mode === 'sink') {
      target = Math.min(target, top);
      continue;
    }
    origin.set(x, box.min.y + 0.05, z);
    ray.set(origin, DOWN);
    ray.far = reach + 0.05;
    for (const h of ray.intersectObjects(surfaces, true)) {
      if (isPartOf(h.object, obj) || !(h.object as THREE.Mesh).isMesh || !h.object.visible) continue;
      top = Math.max(top, h.point.y);
      break;
    }
    target = Math.max(target, top);
  }
  const dy = target - box.min.y;
  if (!isFinite(dy) || Math.abs(dy) > reach) return 0;
  obj.position.y += dy;
  obj.updateWorldMatrix(false, true);
  return dy;
}
