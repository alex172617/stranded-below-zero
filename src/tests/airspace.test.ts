import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { Airspace, approachPath, HELI_CLEAR_MARGIN, HELI_CLEAR_RADIUS } from '../world/Airspace';

const flat = () => 0;

describe('Airspace', () => {
  it('reports the highest obstacle within the radius only', () => {
    const air = new Airspace(flat, [
      { x: 0, z: 0, top: 40 },
      { x: 20, z: 0, top: 90 },
    ]);
    expect(air.ceiling(3, 0, 9)).toBe(40);
    expect(air.ceiling(14, 0, 9)).toBe(90);
    expect(air.ceiling(-30, 0, 9)).toBe(0);
  });

  it('includes the ground around the point', () => {
    const air = new Airspace((x) => (x > 5 ? 50 : 0), []);
    expect(air.ceiling(0, 0, 9)).toBe(50);
  });

  it('slope-limits the safe profile in both directions', () => {
    const air = new Airspace(flat, [{ x: 200, z: 0, top: 60 }]);
    const track = Array.from({ length: 101 }, (_, i) => ({ x: i * 4, z: 0 }));
    const safe = air.safeProfile(track, 9, 8, 0.5);
    expect(Math.max(...safe)).toBe(68);
    for (let i = 1; i < safe.length; i++) expect(Math.abs(safe[i] - safe[i - 1])).toBeLessThanOrEqual(0.5 * 4 + 1e-9);
    expect(safe[0]).toBe(8); // far from the tree: ground + margin
  });

  it('builds an approach that clears every obstacle, then descends vertically', () => {
    const trees = [];
    for (let x = -400; x <= -30; x += 13) for (let z = -40; z <= 160; z += 13) trees.push({ x, z, top: 45 + ((x * 7 + z * 3) % 15) });
    const air = new Airspace(flat, trees);
    const land = new THREE.Vector3(0, 0.1, 0);
    const curve = approachPath(air,
      [new THREE.Vector2(-330, 120), new THREE.Vector2(-210, 60), new THREE.Vector2(-90, 20), new THREE.Vector2(-25, 4), new THREE.Vector2(0, 0)],
      [150, 120, 70, 30, 22], land);
    let worst = Infinity;
    for (const p of curve.getSpacedPoints(800)) {
      if (Math.hypot(p.x, p.z) < 1) continue; // the vertical descent over the (tree-free) clearing
      worst = Math.min(worst, p.y - air.ceiling(p.x, p.z, HELI_CLEAR_RADIUS));
    }
    expect(worst).toBeGreaterThan(HELI_CLEAR_MARGIN - 1.5);
    const end = curve.getPointAt(1);
    expect(end.distanceTo(land)).toBeLessThan(1e-6);
    const nearEnd = curve.getPointAt(0.97);
    expect(Math.hypot(nearEnd.x, nearEnd.z)).toBeLessThan(0.5);
  });
});
