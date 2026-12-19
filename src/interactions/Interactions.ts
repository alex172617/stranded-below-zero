/**
 * Look-at interaction system: picks the interactable nearest the view ray
 * within reach and exposes its contextual prompt. Interactables are plain
 * data (position, radius, callbacks) so mission code can register them
 * without touching rendering.
 */
import * as THREE from 'three';

export interface Interactable {
  id: string;
  position: THREE.Vector3;
  radius: number;
  /** Prompt text, or null to hide (e.g. requirements unmet but silent). */
  prompt: () => string | null;
  action: () => void;
  enabled: () => boolean;
  /** Optional 3D model to remove when picked up. */
  object?: THREE.Object3D;
  reach?: number;
}

export class Interactions {
  readonly list: Interactable[] = [];
  current: Interactable | null = null;

  add(i: Interactable): Interactable {
    this.list.push(i);
    return i;
  }

  remove(id: string) {
    const i = this.list.findIndex((x) => x.id === id);
    if (i >= 0) {
      const it = this.list[i];
      it.object?.removeFromParent();
      this.list.splice(i, 1);
    }
    if (this.current?.id === id) this.current = null;
  }

  clear() {
    for (const i of this.list) i.object?.removeFromParent();
    this.list.length = 0;
    this.current = null;
  }

  update(cam: THREE.Camera) {
    const origin = cam.getWorldPosition(_o);
    const dir = cam.getWorldDirection(_d);
    let best: Interactable | null = null;
    let bestScore = Infinity;
    for (const it of this.list) {
      if (!it.enabled()) continue;
      const reach = it.reach ?? 2.8;
      const to = _t.copy(it.position).sub(origin);
      const dist = to.length();
      if (dist > reach + it.radius) continue;
      const along = to.dot(dir);
      if (along < -0.2) continue;
      const perp = Math.sqrt(Math.max(0, dist * dist - along * along));
      // Accept if the ray passes within the radius, or the object is very close & roughly ahead.
      const ok = perp < it.radius + 0.05 || (dist < 1.0 && along > 0.2);
      if (!ok) continue;
      const score = perp / (it.radius + 0.01) + dist * 0.2;
      if (score < bestScore) {
        bestScore = score;
        best = it;
      }
    }
    this.current = best;
  }

  interact(): boolean {
    if (!this.current) return false;
    this.current.action();
    return true;
  }
}

const _o = new THREE.Vector3();
const _d = new THREE.Vector3();
const _t = new THREE.Vector3();
