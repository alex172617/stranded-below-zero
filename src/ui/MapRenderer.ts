/**
 * Draws the printed topographic map (contours, river, trails, landmarks,
 * grid, north arrow, scale) to a canvas. The same renderer draws the
 * player's recorded route and decision markers for the expedition report.
 */
import type { HeightField } from '../world/Terrain';
import { LANDMARKS, TRAILS, WORLD_HALF, riverHalfWidth, riverX } from '../world/Layout';
import { Noise2D } from '../core/Noise';

const EXT = WORLD_HALF + 10; // meters shown each side of center

export interface RoutePoint {
  x: number;
  z: number;
  t: number;
}

export interface MapMarker {
  x: number;
  z: number;
  label: string;
  color: string;
  id: string;
}

/** Marching-squares contour segments for a scalar grid. */
export function contourSegments(field: Float32Array, nx: number, ny: number, level: number): number[] {
  const out: number[] = [];
  const v = (i: number, j: number) => field[j * nx + i];
  for (let j = 0; j < ny - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const a = v(i, j), b = v(i + 1, j), c = v(i + 1, j + 1), d = v(i, j + 1);
      let idx = 0;
      if (a > level) idx |= 1;
      if (b > level) idx |= 2;
      if (c > level) idx |= 4;
      if (d > level) idx |= 8;
      if (idx === 0 || idx === 15) continue;
      const lerp = (p: number, q: number) => (level - p) / (q - p);
      const top = [i + lerp(a, b), j];
      const right = [i + 1, j + lerp(b, c)];
      const bottom = [i + lerp(d, c), j + 1];
      const left = [i, j + lerp(a, d)];
      const seg = (p: number[], q: number[]) => out.push(p[0], p[1], q[0], q[1]);
      switch (idx) {
        case 1: case 14: seg(left, top); break;
        case 2: case 13: seg(top, right); break;
        case 3: case 12: seg(left, right); break;
        case 4: case 11: seg(right, bottom); break;
        case 5: seg(left, top); seg(right, bottom); break;
        case 6: case 9: seg(top, bottom); break;
        case 7: case 8: seg(left, bottom); break;
        case 10: seg(top, right); seg(left, bottom); break;
      }
    }
  }
  return out;
}

export class MapRenderer {
  private base: HTMLCanvasElement | null = null;

  constructor(private hf: HeightField) {}

  /** Map coordinates → canvas pixels. */
  static toPx(x: number, z: number, size: number): [number, number] {
    return [((x + EXT) / (2 * EXT)) * size, ((z + EXT) / (2 * EXT)) * size];
  }

  /** Renders (and caches) the base map. */
  baseMap(size = 1000): HTMLCanvasElement {
    if (this.base && this.base.width === size) return this.base;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d')!;
    // Paper
    g.fillStyle = '#e6dfca';
    g.fillRect(0, 0, size, size);
    // Hillshade (very light) + forest tint
    const N = 210;
    const field = new Float32Array(N * N);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const x = -EXT + ((i + 0.5) / N) * 2 * EXT;
      const z = -EXT + ((j + 0.5) / N) * 2 * EXT;
      field[j * N + i] = this.hf.height(x, z);
    }
    const img = g.getImageData(0, 0, size, size);
    for (let py = 0; py < size; py += 2) for (let px = 0; px < size; px += 2) {
      const x = -EXT + (px / size) * 2 * EXT;
      const z = -EXT + (py / size) * 2 * EXT;
      const n = this.hf.normal(x, z);
      const shade = Math.max(0, n.x * -0.5 + n.y * 0.6 + n.z * -0.5);
      const [, , , clearing] = this.hf.control01(x, z);
      const forestTint = clearing > 0.4 ? 0 : 1;
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        const o = ((py + dy) * size + px + dx) * 4;
        const k = 0.86 + shade * 0.18;
        img.data[o] = 230 * k - forestTint * 18;
        img.data[o + 1] = 223 * k - forestTint * 6;
        img.data[o + 2] = 202 * k - forestTint * 22;
      }
    }
    g.putImageData(img, 0, 0);
    // Contours: 2.5 m interval, index every 10 m
    const cell = size / N;
    for (let lv = -5; lv < 120; lv += 2.5) {
      const segs = contourSegments(field, N, N, lv);
      const index = Math.abs(lv % 10) < 0.01;
      g.strokeStyle = index ? 'rgba(120, 82, 46, 0.75)' : 'rgba(140, 100, 60, 0.38)';
      g.lineWidth = index ? 1.3 : 0.7;
      g.beginPath();
      for (let s = 0; s < segs.length; s += 4) {
        g.moveTo((segs[s] + 0.5) * cell, (segs[s + 1] + 0.5) * cell);
        g.lineTo((segs[s + 2] + 0.5) * cell, (segs[s + 3] + 0.5) * cell);
      }
      g.stroke();
    }
    // Grid (100 m)
    g.strokeStyle = 'rgba(40, 60, 80, 0.18)';
    g.lineWidth = 1;
    for (let m = -200; m <= 200; m += 100) {
      const [p] = MapRenderer.toPx(m, 0, size);
      g.beginPath();
      g.moveTo(p, 0);
      g.lineTo(p, size);
      g.stroke();
      g.beginPath();
      g.moveTo(0, p);
      g.lineTo(size, p);
      g.stroke();
    }
    // River
    g.fillStyle = 'rgba(70, 120, 150, 0.75)';
    g.beginPath();
    const left: [number, number][] = [];
    const right: [number, number][] = [];
    for (let z = -EXT; z <= EXT; z += 2) {
      const x = riverX(z);
      const w = riverHalfWidth(z);
      left.push(MapRenderer.toPx(x - w, z, size));
      right.push(MapRenderer.toPx(x + w, z, size));
    }
    left.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    for (let i = right.length - 1; i >= 0; i--) g.lineTo(right[i][0], right[i][1]);
    g.closePath();
    g.fill();
    // Trails
    g.setLineDash([7, 5]);
    g.strokeStyle = 'rgba(90, 50, 25, 0.9)';
    g.lineWidth = 2;
    for (const t of TRAILS) {
      g.beginPath();
      t.points.forEach(([x, z], i) => {
        const [px, py] = MapRenderer.toPx(x, z, size);
        if (i) g.lineTo(px, py);
        else g.moveTo(px, py);
      });
      g.stroke();
    }
    g.setLineDash([]);
    // Landmarks
    const font = Math.round(size / 58);
    g.font = `600 ${font}px "Helvetica Neue", Arial, sans-serif`;
    for (const l of LANDMARKS) {
      if (!l.onMap) continue;
      const [px, py] = MapRenderer.toPx(l.x, l.z, size);
      g.fillStyle = '#1f2b24';
      g.strokeStyle = '#1f2b24';
      g.lineWidth = 2;
      const s = size / 110;
      switch (l.id) {
        case 'tower':
          g.beginPath();
          g.moveTo(px, py - s * 1.6);
          g.lineTo(px - s, py + s);
          g.lineTo(px + s, py + s);
          g.closePath();
          g.stroke();
          g.beginPath();
          g.arc(px, py - s * 1.6, s * 0.35, 0, Math.PI * 2);
          g.fill();
          break;
        case 'bridge':
          g.fillRect(px - s * 1.2, py - s * 0.35, s * 2.4, s * 0.7);
          break;
        case 'ford':
          g.beginPath();
          for (let k = -1; k <= 1; k++) {
            g.moveTo(px - s, py + k * s * 0.5);
            g.quadraticCurveTo(px, py + k * s * 0.5 - s * 0.4, px + s, py + k * s * 0.5);
          }
          g.stroke();
          break;
        case 'lz':
        case 'meadow':
          g.beginPath();
          g.arc(px, py, s * 1.1, 0, Math.PI * 2);
          g.stroke();
          g.font = `700 ${font}px "Helvetica Neue", Arial, sans-serif`;
          g.textAlign = 'center';
          g.textBaseline = 'middle';
          g.fillText('H', px, py + 1);
          break;
        default:
          g.fillRect(px - s * 0.7, py - s * 0.7, s * 1.4, s * 1.4);
      }
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      g.font = `600 ${font}px "Helvetica Neue", Arial, sans-serif`;
      g.fillStyle = 'rgba(230, 223, 202, 0.85)';
      const label = l.name.toUpperCase();
      const tw = g.measureText(label).width;
      const lx = px + s * 1.8;
      const ly = py;
      g.fillRect(lx - 3, ly - font * 0.7, tw + 6, font * 1.4);
      g.fillStyle = '#1f2b24';
      g.fillText(label, lx, ly);
    }
    // Ridge label
    g.save();
    g.translate(...MapRenderer.toPx(172, -60, size));
    g.rotate(-Math.PI / 2.3);
    g.font = `italic ${Math.round(font * 1.1)}px Georgia, serif`;
    g.fillStyle = 'rgba(100, 60, 30, 0.75)';
    g.fillText('E A S T   R I D G E', 0, 0);
    g.restore();
    g.save();
    g.translate(...MapRenderer.toPx(riverX(-150) + 14, -150, size));
    g.rotate(Math.PI / 2.2);
    g.font = `italic ${Math.round(font * 1.0)}px Georgia, serif`;
    g.fillStyle = 'rgba(40, 80, 110, 0.85)';
    g.fillText('Caribou Fork', 0, 0);
    g.restore();
    // North arrow & scale
    const na = MapRenderer.toPx(-190, -180, size);
    g.fillStyle = '#1f2b24';
    g.beginPath();
    g.moveTo(na[0], na[1] - size / 40);
    g.lineTo(na[0] - size / 90, na[1] + size / 80);
    g.lineTo(na[0], na[1] + size / 160);
    g.lineTo(na[0] + size / 90, na[1] + size / 80);
    g.closePath();
    g.fill();
    g.font = `700 ${font}px "Helvetica Neue", Arial, sans-serif`;
    g.textAlign = 'center';
    g.fillText('N', na[0], na[1] - size / 30);
    const sb0 = MapRenderer.toPx(100, 196, size);
    const sb1 = MapRenderer.toPx(200, 196, size);
    g.fillRect(sb0[0], sb0[1], sb1[0] - sb0[0], 3);
    g.font = `${Math.round(font * 0.85)}px "Helvetica Neue", Arial, sans-serif`;
    g.fillText('100 m', (sb0[0] + sb1[0]) / 2, sb0[1] - 8);
    g.textAlign = 'left';
    g.fillText('CONTOUR INTERVAL 2.5 m', MapRenderer.toPx(-200, 196, size)[0], sb0[1]);
    g.font = `600 ${Math.round(font * 1.2)}px "Helvetica Neue", Arial, sans-serif`;
    g.fillText('CARIBOU FORK RESEARCH STATION', MapRenderer.toPx(-200, -200, size)[0] + size / 25, MapRenderer.toPx(0, -193, size)[1]);
    this.base = c;
    return c;
  }

  /** Base map plus the player's route and decision markers. */
  routeMap(route: RoutePoint[], markers: MapMarker[], size = 1000, highlight?: string): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d')!;
    g.drawImage(this.baseMap(size), 0, 0);
    if (route.length > 1) {
      const t0 = route[0].t;
      const t1 = route[route.length - 1].t || 1;
      g.lineWidth = 3.2;
      g.lineCap = 'round';
      for (let i = 1; i < route.length; i++) {
        const k = (route[i].t - t0) / Math.max(1, t1 - t0);
        g.strokeStyle = `rgb(${Math.round(46 + k * 171)}, ${Math.round(79 + k * 36)}, ${Math.round(59 - k * 0)})`;
        const [ax, ay] = MapRenderer.toPx(route[i - 1].x, route[i - 1].z, size);
        const [bx, by] = MapRenderer.toPx(route[i].x, route[i].z, size);
        g.beginPath();
        g.moveTo(ax, ay);
        g.lineTo(bx, by);
        g.stroke();
      }
      const [sx, sy] = MapRenderer.toPx(route[0].x, route[0].z, size);
      g.fillStyle = '#2e4f3b';
      g.beginPath();
      g.arc(sx, sy, 6, 0, Math.PI * 2);
      g.fill();
      const last = route[route.length - 1];
      const [ex, ey] = MapRenderer.toPx(last.x, last.z, size);
      g.strokeStyle = '#d9733b';
      g.lineWidth = 3;
      g.beginPath();
      g.arc(ex, ey, 7, 0, Math.PI * 2);
      g.stroke();
    }
    markers.forEach((m) => {
      const [px, py] = MapRenderer.toPx(m.x, m.z, size);
      const s = m.id === highlight ? 13 : 9;
      g.save();
      g.translate(px, py);
      g.rotate(Math.PI / 4);
      g.fillStyle = m.color;
      g.strokeStyle = '#1f2b24';
      g.lineWidth = 2;
      g.fillRect(-s / 2, -s / 2, s, s);
      g.strokeRect(-s / 2, -s / 2, s, s);
      g.restore();
      g.font = `700 ${Math.round(size / 70)}px "Helvetica Neue", Arial, sans-serif`;
      g.fillStyle = '#1f2b24';
      g.textAlign = 'left';
      g.fillText(m.label, px + s, py - s);
    });
    return c;
  }
}

/** Decorative topographic background (data URL) for menus/loading. */
export function topoBackground(seed: number, w = 1600, hgt = 1000): string {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = hgt;
  const g = c.getContext('2d')!;
  const nz = new Noise2D(seed);
  const N = 160;
  const M = Math.round((N * hgt) / w);
  const f = new Float32Array(N * M);
  for (let j = 0; j < M; j++) for (let i = 0; i < N; i++) f[j * N + i] = nz.fbm(i / 40, j / 40, 4);
  const cell = w / N;
  for (let lv = -0.9; lv < 0.9; lv += 0.06) {
    const segs = contourSegments(f, N, M, lv);
    g.strokeStyle = Math.abs(lv % 0.3) < 0.02 ? 'rgba(236,230,214,0.5)' : 'rgba(236,230,214,0.22)';
    g.lineWidth = 1;
    g.beginPath();
    for (let s = 0; s < segs.length; s += 4) {
      g.moveTo(segs[s] * cell, segs[s + 1] * cell);
      g.lineTo(segs[s + 2] * cell, segs[s + 3] * cell);
    }
    g.stroke();
  }
  return c.toDataURL('image/png');
}
