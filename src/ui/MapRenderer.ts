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

  /** Renders (and caches) the base map: a clean printed topographic sheet. */
  baseMap(size = 1000): HTMLCanvasElement {
    if (this.base && this.base.width === size) return this.base;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d')!;
    const u = size / 1000; // one unit at the 1000 px reference size
    const INK = '#2a2f2a';
    const PAPER = '#efe9d7';
    const font = (w: number | string, px: number, family = '"Helvetica Neue", Arial, sans-serif') => `${w} ${Math.round(px * u)}px ${family}`;
    // Paper, a very light hillshade, and a soft green where the forest is.
    g.fillStyle = PAPER;
    g.fillRect(0, 0, size, size);
    const N = 210;
    const field = new Float32Array(N * N);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const x = -EXT + ((i + 0.5) / N) * 2 * EXT;
      const z = -EXT + ((j + 0.5) / N) * 2 * EXT;
      field[j * N + i] = this.hf.height(x, z);
    }
    const img = g.getImageData(0, 0, size, size);
    const step = 4;
    for (let py = 0; py < size; py += step) for (let px = 0; px < size; px += step) {
      const x = -EXT + ((px + step / 2) / size) * 2 * EXT;
      const z = -EXT + ((py + step / 2) / size) * 2 * EXT;
      const n = this.hf.normal(x, z);
      const shade = Math.max(0, n.x * -0.45 + n.y * 0.7 + n.z * -0.45);
      const [, , , clearing] = this.hf.control01(x, z);
      const forest = 1 - Math.min(1, Math.max(0, (clearing - 0.25) / 0.3));
      const k = 0.955 + shade * 0.06;
      for (let dy = 0; dy < step; dy++) for (let dx = 0; dx < step; dx++) {
        const o = ((py + dy) * size + px + dx) * 4;
        img.data[o] = (239 - forest * 22) * k;
        img.data[o + 1] = (233 - forest * 10) * k;
        img.data[o + 2] = (215 - forest * 26) * k;
      }
    }
    g.putImageData(img, 0, 0);
    // Contours: 5 m, with a darker index contour every 25 m.
    const cell = size / N;
    g.lineJoin = 'round';
    for (let lv = -5; lv < 120; lv += 5) {
      const segs = contourSegments(field, N, N, lv);
      const index = Math.abs(lv % 25) < 0.01;
      g.strokeStyle = index ? 'rgba(138, 92, 52, 0.62)' : 'rgba(150, 108, 66, 0.26)';
      g.lineWidth = (index ? 1.2 : 0.7) * u;
      g.beginPath();
      for (let s = 0; s < segs.length; s += 4) {
        g.moveTo((segs[s] + 0.5) * cell, (segs[s + 1] + 0.5) * cell);
        g.lineTo((segs[s + 2] + 0.5) * cell, (segs[s + 3] + 0.5) * cell);
      }
      g.stroke();
    }
    // River: blue water with a darker bank line.
    const left: [number, number][] = [];
    const right: [number, number][] = [];
    for (let z = -EXT; z <= EXT; z += 2) {
      const x = riverX(z);
      const w = riverHalfWidth(z);
      left.push(MapRenderer.toPx(x - w, z, size));
      right.push(MapRenderer.toPx(x + w, z, size));
    }
    g.beginPath();
    left.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    for (let i = right.length - 1; i >= 0; i--) g.lineTo(right[i][0], right[i][1]);
    g.closePath();
    g.fillStyle = '#a9cbd8';
    g.fill();
    g.strokeStyle = '#5f93ab';
    g.lineWidth = 1.2 * u;
    for (const side of [left, right]) {
      g.beginPath();
      side.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.stroke();
    }
    // Trails: a thin dashed brown line.
    g.setLineDash([6 * u, 4 * u]);
    g.strokeStyle = 'rgba(120, 66, 34, 0.85)';
    g.lineWidth = 1.6 * u;
    g.lineCap = 'round';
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
    // Landmark symbols.
    const s = 8 * u;
    const taken: [number, number, number, number][] = [];
    const halo = (text: string, x: number, y: number) => {
      g.lineWidth = 4 * u;
      g.strokeStyle = 'rgba(239, 233, 215, 0.95)';
      g.strokeText(text, x, y);
      g.fillText(text, x, y);
    };
    const marks = LANDMARKS.filter((l) => l.onMap).map((l) => ({ l, p: MapRenderer.toPx(l.x, l.z, size) }));
    for (const { l, p: [px, py] } of marks) {
      g.fillStyle = INK;
      g.strokeStyle = INK;
      g.lineWidth = 1.6 * u;
      switch (l.id) {
        case 'tower':
          g.beginPath();
          g.moveTo(px, py - s * 1.3);
          g.lineTo(px - s * 0.8, py + s * 0.8);
          g.lineTo(px + s * 0.8, py + s * 0.8);
          g.closePath();
          g.stroke();
          g.beginPath();
          g.arc(px, py - s * 1.3, s * 0.3, 0, Math.PI * 2);
          g.fill();
          break;
        case 'bridge':
          g.fillRect(px - s * 1.1, py - s * 0.28, s * 2.2, s * 0.56);
          break;
        case 'ford':
          g.beginPath();
          for (let k = -1; k <= 1; k++) {
            g.moveTo(px - s, py + k * s * 0.45);
            g.quadraticCurveTo(px, py + k * s * 0.45 - s * 0.35, px + s, py + k * s * 0.45);
          }
          g.stroke();
          break;
        case 'lz':
        case 'meadow':
          g.fillStyle = 'rgba(239, 233, 215, 0.9)';
          g.beginPath();
          g.arc(px, py, s * 1.05, 0, Math.PI * 2);
          g.fill();
          g.stroke();
          g.fillStyle = INK;
          g.font = font(700, 11);
          g.textAlign = 'center';
          g.textBaseline = 'middle';
          g.fillText('H', px, py + 0.5 * u);
          break;
        case 'trailhead':
          g.beginPath();
          g.arc(px, py, s * 0.45, 0, Math.PI * 2);
          g.fill();
          break;
        default:
          g.fillRect(px - s * 0.55, py - s * 0.55, s * 1.1, s * 1.1);
      }
      taken.push([px - s * 1.2, py - s * 1.4, px + s * 1.2, py + s * 1.1]);
    }
    // Labels: beside each symbol, on the side that is clear of other labels, symbols, the river and the edge.
    g.font = font(500, 14);
    g.textBaseline = 'middle';
    const overlaps = (r: [number, number, number, number]) =>
      taken.some((t) => r[0] < t[2] && r[2] > t[0] && r[1] < t[3] && r[3] > t[1]);
    const inRiver = (r: [number, number, number, number]) => {
      for (let k = 0; k <= 4; k++) {
        const x = r[0] + ((r[2] - r[0]) * k) / 4;
        const y = (r[1] + r[3]) / 2;
        const wx = -EXT + (x / size) * 2 * EXT;
        const wz = -EXT + (y / size) * 2 * EXT;
        if (Math.abs(wx - riverX(wz)) < riverHalfWidth(wz) + 2) return true;
      }
      return false;
    };
    const margin = 28 * u;
    for (const { l, p: [px, py] } of marks) {
      const text = l.name;
      const tw = g.measureText(text).width;
      const th = 16 * u;
      const gap = s * 1.5;
      const options: [number, number, CanvasTextAlign][] = [
        [px + gap, py, 'left'],
        [px - gap, py, 'right'],
        [px, py - gap - th * 0.4, 'center'],
        [px, py + gap + th * 0.4, 'center'],
        [px + gap * 0.8, py - gap, 'left'],
        [px - gap * 0.8, py + gap, 'right'],
      ];
      let pick = options[0];
      let best = 1e9;
      options.forEach((o, i) => {
        const x0 = o[2] === 'left' ? o[0] : o[2] === 'right' ? o[0] - tw : o[0] - tw / 2;
        const r: [number, number, number, number] = [x0 - 3 * u, o[1] - th / 2, x0 + tw + 3 * u, o[1] + th / 2];
        let cost = i * 0.5;
        if (overlaps(r)) cost += 100;
        if (inRiver(r)) cost += 40;
        if (r[0] < margin || r[2] > size - margin || r[1] < margin || r[3] > size - margin) cost += 80;
        if (cost < best) [best, pick] = [cost, o];
      });
      const x0 = pick[2] === 'left' ? pick[0] : pick[2] === 'right' ? pick[0] - tw : pick[0] - tw / 2;
      taken.push([x0 - 3 * u, pick[1] - th / 2, x0 + tw + 3 * u, pick[1] + th / 2]);
      g.textAlign = pick[2];
      g.fillStyle = INK;
      halo(text, pick[0], pick[1]);
    }
    // Feature names in italics.
    g.textAlign = 'left';
    g.save();
    g.translate(...MapRenderer.toPx(172, -40, size));
    g.rotate(-Math.PI / 2.3);
    g.font = font('italic 400', 15, 'Georgia, serif');
    g.fillStyle = 'rgba(110, 72, 40, 0.8)';
    g.fillText('E A S T   R I D G E', 0, 0);
    g.restore();
    g.save();
    g.translate(...MapRenderer.toPx(riverX(-160) + 13, -160, size));
    g.rotate(Math.PI / 2.2);
    g.font = font('italic 400', 14, 'Georgia, serif');
    g.fillStyle = 'rgba(46, 96, 124, 0.9)';
    g.fillText('Caribou Fork', 0, 0);
    g.restore();
    // Neatline with 100 m ticks.
    const inset = 10 * u;
    g.strokeStyle = INK;
    g.lineWidth = 1.4 * u;
    g.strokeRect(inset, inset, size - inset * 2, size - inset * 2);
    g.lineWidth = 1 * u;
    for (let m = -200; m <= 200; m += 100) {
      const [p] = MapRenderer.toPx(m, 0, size);
      for (const [a, b] of [[inset, inset + 7 * u], [size - inset, size - inset - 7 * u]]) {
        g.beginPath();
        g.moveTo(p, a);
        g.lineTo(p, b);
        g.moveTo(a, p);
        g.lineTo(b, p);
        g.stroke();
      }
    }
    // Title block, top left: name, north arrow, scale and contour interval.
    const bx = inset + 14 * u;
    const by = inset + 14 * u;
    const bw = 300 * u;
    const bh = 84 * u;
    g.fillStyle = 'rgba(239, 233, 215, 0.94)';
    g.fillRect(bx, by, bw, bh);
    g.strokeStyle = INK;
    g.lineWidth = 1 * u;
    g.strokeRect(bx, by, bw, bh);
    g.fillStyle = INK;
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.font = font(700, 15);
    g.fillText('CARIBOU FORK', bx + 12 * u, by + 24 * u);
    g.font = font(400, 12);
    g.fillText('Research Station · contours 5 m', bx + 12 * u, by + 41 * u);
    // Scale bar: 0–100 m in two blocks.
    const [s0] = MapRenderer.toPx(0, 0, size);
    const [s1] = MapRenderer.toPx(100, 0, size);
    const L = s1 - s0;
    const sx = bx + 12 * u;
    const sy = by + 58 * u;
    g.fillRect(sx, sy, L / 2, 5 * u);
    g.strokeRect(sx, sy, L, 5 * u);
    g.font = font(400, 10.5);
    g.fillText('0', sx - 2 * u, sy + 18 * u);
    g.textAlign = 'right';
    g.fillText('100 m', sx + L + 4 * u, sy + 18 * u);
    g.textAlign = 'left';
    // North arrow.
    const nx = bx + bw - 26 * u;
    const ny = by + 46 * u;
    g.beginPath();
    g.moveTo(nx, ny - 22 * u);
    g.lineTo(nx - 8 * u, ny + 10 * u);
    g.lineTo(nx, ny + 4 * u);
    g.closePath();
    g.fill();
    g.beginPath();
    g.moveTo(nx, ny - 22 * u);
    g.lineTo(nx + 8 * u, ny + 10 * u);
    g.lineTo(nx, ny + 4 * u);
    g.closePath();
    g.stroke();
    g.textAlign = 'center';
    g.font = font(700, 12);
    g.fillText('N', nx, ny - 27 * u);
    g.textAlign = 'left';
    this.base = c;
    MapRenderer.publish(c);
    return c;
  }

  /** The printed map as a texture for the 3D map sheet (ItemModels), shared and updated when a map is drawn. */
  static readonly print: { canvas: HTMLCanvasElement | null; listeners: Set<(c: HTMLCanvasElement) => void> } = { canvas: null, listeners: new Set() };
  private static publish(c: HTMLCanvasElement) {
    MapRenderer.print.canvas = c;
    for (const f of MapRenderer.print.listeners) f(c);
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
