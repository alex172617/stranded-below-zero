/**
 * Visible breath: small, soft vapor puffs in front of the camera in freezing
 * air. Breathing is faster while sprinting or low on stamina.
 */
import * as THREE from 'three';

function puffTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(32, 32, 2, 32, 32, 30);
  grd.addColorStop(0, 'rgba(255,255,255,0.55)');
  grd.addColorStop(0.5, 'rgba(255,255,255,0.18)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

interface Puff {
  sprite: THREE.Sprite;
  t: number;
  life: number;
  vel: THREE.Vector3;
}

export class Breath {
  readonly group = new THREE.Group();
  private puffs: Puff[] = [];
  private timer = 1;
  private mat: THREE.SpriteMaterial;
  private next = 0;

  constructor(count = 6) {
    this.mat = new THREE.SpriteMaterial({ map: puffTexture(), transparent: true, depthWrite: false, opacity: 0 });
    for (let i = 0; i < count; i++) {
      const s = new THREE.Sprite(this.mat.clone());
      s.visible = false;
      s.renderOrder = 6;
      this.group.add(s);
      this.puffs.push({ sprite: s, t: 1, life: 1, vel: new THREE.Vector3() });
    }
  }

  /**
   * @param active breath is visible (freezing air, not in a heated room)
   * @param rate breaths per second
   * @param tint ambient light color so puffs never glow in the dark
   */
  update(dt: number, active: boolean, rate: number, tint: THREE.Color, brightness: number) {
    this.timer -= dt;
    if (active && this.timer <= 0) {
      this.timer = 1 / rate * (0.85 + Math.random() * 0.3);
      const p = this.puffs[this.next];
      this.next = (this.next + 1) % this.puffs.length;
      p.t = 0;
      p.life = 1.3 + Math.random() * 0.5;
      p.sprite.position.set((Math.random() - 0.5) * 0.04, -0.13, -0.32);
      p.vel.set((Math.random() - 0.5) * 0.06, 0.05, -0.22);
      p.sprite.visible = true;
    }
    for (const p of this.puffs) {
      if (!p.sprite.visible) continue;
      p.t += dt;
      const k = p.t / p.life;
      if (k >= 1) {
        p.sprite.visible = false;
        continue;
      }
      p.sprite.position.addScaledVector(p.vel, dt);
      const s = 0.06 + k * 0.22;
      p.sprite.scale.set(s, s * 0.8, 1);
      const m = p.sprite.material as THREE.SpriteMaterial;
      m.color.copy(tint).multiplyScalar(brightness);
      m.opacity = Math.sin(Math.min(1, k * 4) * Math.PI * 0.5) * (1 - k) * 0.5;
    }
  }
}
