/**
 * Procedurally painted alpha textures for foliage cards. Painted at load time
 * from seeded randomness, so no external foliage assets are required.
 */
import * as THREE from 'three';
import { Random } from '../core/Random';

function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  return { c, g };
}

function toTexture(c: HTMLCanvasElement, srgb = true): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = 8;
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
}

/**
 * Alpha-cutout cards (needles, twigs). A canvas stores colour premultiplied, so
 * transparent pixels are black and mipmaps pull dark fringes into the edges.
 * This copies the canvas into a data texture and fills the colour of
 * transparent pixels with the colour of the nearest strokes (alpha unchanged).
 */
function cutoutTexture(c: HTMLCanvasElement): THREE.Texture {
  const w = c.width;
  const h = c.height;
  const d = c.getContext('2d')!.getImageData(0, 0, w, h).data;
  const blur = document.createElement('canvas');
  blur.width = w;
  blur.height = h;
  const bg = blur.getContext('2d')!;
  for (const r of [24, 8, 3]) {
    bg.filter = `blur(${r}px)`;
    bg.drawImage(c, 0, 0);
  }
  const b = bg.getImageData(0, 0, w, h).data;
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const o = ((h - 1 - y) * w + x) * 4; // flip rows: canvas textures are uploaded with flipY
      const solid = d[i + 3] > 250 || b[i + 3] === 0;
      out[o] = solid ? d[i] : b[i];
      out[o + 1] = solid ? d[i + 1] : b[i + 1];
      out[o + 2] = solid ? d[i + 2] : b[i + 2];
      out[o + 3] = d[i + 3];
    }
  }
  const t = new THREE.DataTexture(out, w, h, THREE.RGBAFormat);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  t.generateMipmaps = true;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.needsUpdate = true;
  return t;
}

const hsl = (h: number, s: number, l: number, a = 1) => `hsla(${h},${s}%,${l}%,${a})`;

/**
 * Douglas-fir / hemlock style branch: twig running left→right with dense
 * short needles. The card is mapped with u along the branch.
 */
export function needleBranchTexture(seed: number, hue = 105, light = 24): THREE.Texture {
  const W = 512;
  const H = 256;
  const { c, g } = canvas(W, H);
  const r = new Random(seed);
  g.clearRect(0, 0, W, H);
  g.lineCap = 'round';
  const twig = (x0: number, y0: number, ang: number, len: number, depth: number, width: number) => {
    const steps = Math.max(4, Math.floor(len / 6));
    let x = x0;
    let y = y0;
    let a = ang;
    const pts: [number, number, number][] = [];
    for (let s = 0; s < steps; s++) {
      a += r.range(-0.06, 0.06);
      x += Math.cos(a) * (len / steps);
      y += Math.sin(a) * (len / steps);
      pts.push([x, y, a]);
    }
    g.strokeStyle = hsl(28, 30, 22);
    g.lineWidth = width;
    g.beginPath();
    g.moveTo(x0, y0);
    for (const p of pts) g.lineTo(p[0], p[1]);
    g.stroke();
    // needles
    for (let s = 0; s < pts.length; s++) {
      const [px, py, pa] = pts[s];
      const t = s / pts.length;
      const nl = (8 + r.range(0, 6)) * (1 - t * 0.35) * (depth === 0 ? 1.15 : 1);
      for (let k = 0; k < 6; k++) {
        const side = k % 2 === 0 ? 1 : -1;
        const na = pa + side * r.range(0.6, 1.3) + r.range(-0.2, 0.2);
        const l = hsl(hue + r.range(-12, 10), 22 + r.range(-6, 10), light + r.range(-6, 9) + t * 5);
        g.strokeStyle = l;
        g.lineWidth = r.range(2.2, 3.2);
        g.beginPath();
        g.moveTo(px, py);
        g.lineTo(px + Math.cos(na) * nl, py + Math.sin(na) * nl);
        g.stroke();
      }
    }
    if (depth < 2) {
      for (let s = 2; s < pts.length - 1; s += r.int(2, 4)) {
        const [px, py, pa] = pts[s];
        const side = r.chance(0.5) ? 1 : -1;
        const t = s / pts.length;
        twig(px, py, pa + side * r.range(0.5, 0.95), len * r.range(0.28, 0.46) * (1 - t * 0.5), depth + 1, width * 0.6);
      }
    }
  };
  // two overlapping main twigs for density
  twig(4, H * 0.5, r.range(-0.08, 0.08), W * 0.95, 0, 4);
  twig(30, H * 0.5 + r.range(-20, 20), r.range(-0.12, 0.12), W * 0.75, 1, 2.5);
  return cutoutTexture(c);
}

/**
 * Bare winter twigs (paper birch crown, willow): a forking branch with fine,
 * slightly zig-zag twigs on a transparent card. u runs along the branch.
 */
export function bareTwigTexture(seed: number, hue = 15, sat = 18, light = 20): THREE.Texture {
  const W = 512;
  const H = 256;
  const { c, g } = canvas(W, H);
  const r = new Random(seed);
  g.lineCap = 'round';
  const branch = (x0: number, y0: number, ang: number, len: number, depth: number, width: number) => {
    const steps = Math.max(3, Math.floor(len / 9));
    let x = x0;
    let y = y0;
    let a = ang;
    for (let s = 0; s < steps; s++) {
      // Twigs zig-zag slightly at each bud.
      a += r.range(-0.16, 0.16);
      const nx = x + Math.cos(a) * (len / steps);
      const ny = y + Math.sin(a) * (len / steps);
      const t = s / steps;
      g.strokeStyle = hsl(hue + r.range(-6, 6), sat + r.range(-4, 6), light + r.range(-3, 5) + depth * 3);
      g.lineWidth = Math.max(1.4, width * (1 - t * 0.7));
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(nx, ny);
      g.stroke();
      if (depth < 3 && s > 0 && s < steps - 1 && r.chance(depth === 0 ? 0.7 : 0.45)) {
        const side = r.chance(0.5) ? 1 : -1;
        branch(nx, ny, a + side * r.range(0.35, 0.8), (len - (len * s) / steps) * r.range(0.4, 0.7), depth + 1, width * 0.6);
      }
      x = nx;
      y = ny;
    }
  };
  branch(4, H * 0.5, r.range(-0.05, 0.05), W * 0.95, 0, 6);
  branch(40, H * 0.5 + r.range(-12, 12), r.range(-0.25, 0.25), W * 0.7, 1, 3.5);
  // Fade twigs out toward the card's edges, so they taper away instead of
  // being cut off by the card's rectangle.
  g.globalCompositeOperation = 'destination-in';
  const gy = g.createLinearGradient(0, 0, 0, H);
  gy.addColorStop(0, 'rgba(0,0,0,0)');
  gy.addColorStop(0.2, 'rgba(0,0,0,1)');
  gy.addColorStop(0.8, 'rgba(0,0,0,1)');
  gy.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gy;
  g.fillRect(0, 0, W, H);
  const gx = g.createLinearGradient(0, 0, W, 0);
  gx.addColorStop(0, 'rgba(0,0,0,1)');
  gx.addColorStop(0.8, 'rgba(0,0,0,1)');
  gx.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gx;
  g.fillRect(0, 0, W, H);
  g.globalCompositeOperation = 'source-over';
  return cutoutTexture(c);
}

/**
 * Paper birch bark: chalky white with dark horizontal lenticels, black scars
 * where branches were shed, and a few peeling, warmer patches. Tiles in u and v.
 */
export function birchBarkTexture(seed: number): THREE.CanvasTexture {
  const W = 256;
  const H = 512;
  const { c, g } = canvas(W, H);
  const r = new Random(seed);
  g.fillStyle = hsl(36, 12, 86);
  g.fillRect(0, 0, W, H);
  // Soft gray mottling
  for (let i = 0; i < 160; i++) {
    g.fillStyle = hsl(30, 8, r.range(70, 92), 0.25);
    g.beginPath();
    g.ellipse(r.range(0, W), r.range(0, H), r.range(6, 30), r.range(3, 10), 0, 0, Math.PI * 2);
    g.fill();
  }
  // Peeling patches: warm, papery
  for (let i = 0; i < 10; i++) {
    g.fillStyle = hsl(r.range(18, 30), 30, r.range(68, 78), 0.55);
    const x = r.range(0, W);
    const y = r.range(0, H);
    g.fillRect(x, y, r.range(20, 70), r.range(3, 8));
  }
  // Lenticels: thin dark horizontal dashes (drawn wrapped so the texture tiles)
  const wrapDash = (x: number, y: number, w: number, hh: number) => {
    for (const ox of [0, -W, W]) for (const oy of [0, -H, H]) g.fillRect(x + ox, y + oy, w, hh);
  };
  for (let i = 0; i < 260; i++) {
    g.fillStyle = hsl(20, 12, r.range(10, 30), r.range(0.5, 0.9));
    wrapDash(r.range(0, W), r.range(0, H), r.range(6, 34), r.range(1, 2.6));
  }
  // Black branch scars ("eyes")
  for (let i = 0; i < 7; i++) {
    const x = r.range(10, W - 10);
    const y = r.range(10, H - 10);
    const w = r.range(18, 40);
    g.fillStyle = hsl(20, 10, 8, 0.9);
    g.beginPath();
    g.moveTo(x - w / 2, y);
    g.quadraticCurveTo(x, y - r.range(5, 12), x + w / 2, y);
    g.quadraticCurveTo(x, y + r.range(4, 9), x - w / 2, y);
    g.fill();
  }
  const t = toTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** Clumped grass / sedge blades for clearings and riverbanks. */
export function grassTexture(seed: number): THREE.CanvasTexture {
  const W = 256;
  const H = 256;
  const { c, g } = canvas(W, H);
  const r = new Random(seed);
  for (let i = 0; i < 70; i++) {
    const x = W * 0.5 + r.gauss(0, W * 0.18);
    const h = H * r.range(0.45, 0.98);
    const lean = r.range(-0.4, 0.4) * h;
    const w = r.range(2, 4.5);
    const dry = r.chance(0.25);
    g.fillStyle = dry ? hsl(42, 22, r.range(30, 42)) : hsl(r.range(70, 95), r.range(16, 30), r.range(16, 28));
    g.beginPath();
    g.moveTo(x - w, H);
    g.quadraticCurveTo(x + lean * 0.3, H - h * 0.6, x + lean, H - h);
    g.quadraticCurveTo(x + lean * 0.3 + w * 0.4, H - h * 0.6, x + w, H);
    g.closePath();
    g.fill();
  }
  return toTexture(c);
}

/** Painted wooden sign board with routed lettering. */
export function signTexture(text: string): THREE.CanvasTexture {
  const W = 512;
  const H = 96;
  const { c, g } = canvas(W, H);
  const grd = g.createLinearGradient(0, 0, 0, H);
  grd.addColorStop(0, '#4a3524');
  grd.addColorStop(1, '#3b2a1c');
  g.fillStyle = grd;
  g.fillRect(0, 0, W, H);
  const r = new Random(text.length * 977);
  for (let i = 0; i < 40; i++) {
    g.strokeStyle = `rgba(20,12,6,${r.range(0.1, 0.3)})`;
    g.lineWidth = r.range(0.5, 2);
    const y = r.range(0, H);
    g.beginPath();
    g.moveTo(0, y);
    g.bezierCurveTo(W * 0.3, y + r.range(-6, 6), W * 0.6, y + r.range(-6, 6), W, y + r.range(-4, 4));
    g.stroke();
  }
  g.fillStyle = '#e9dfc4';
  g.font = '600 38px "Helvetica Neue", Arial, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  let size = 38;
  while (g.measureText(text).width > W - 40 && size > 18) {
    size -= 2;
    g.font = `600 ${size}px "Helvetica Neue", Arial, sans-serif`;
  }
  g.fillText(text, W / 2, H / 2 + 2);
  return toTexture(c);
}

/** Generic label / paper texture with lines of text. */
export function paperTexture(lines: string[], w = 512, h = 384, title?: string): THREE.CanvasTexture {
  const { c, g } = canvas(w, h);
  g.fillStyle = '#e8e1cf';
  g.fillRect(0, 0, w, h);
  g.fillStyle = '#2b2a26';
  let y = 40;
  if (title) {
    g.font = '700 28px Georgia, serif';
    g.fillText(title, 28, y);
    y += 38;
  }
  g.font = '20px Georgia, serif';
  for (const l of lines) {
    g.fillText(l, 28, y);
    y += 28;
  }
  return toTexture(c);
}

/** Tiles in treeImpostorAtlas: two variants each, in this order. */
export const IMPOSTOR_TILES = { spruce: 0, blackspruce: 2, birch: 4, snag: 6 } as const;

/**
 * Distant-tree silhouettes for the billboard forest: eight 128×256 tiles in a
 * row (white spruce, black spruce, birch, snag; two variants each). The tree
 * fills the tile from the top edge to the ground at the bottom edge, and is
 * drawn at the width it has relative to its height, so the billboard is always
 * half as wide as it is tall.
 */
export function treeImpostorAtlas(seed: number): THREE.CanvasTexture {
  const TW = 128;
  const TH = 256;
  const { c, g } = canvas(TW * 8, TH);
  const r = new Random(seed);
  g.lineCap = 'round';
  const line = (x0: number, y0: number, x1: number, y1: number, w: number, col: string) => {
    g.strokeStyle = col;
    g.lineWidth = w;
    g.beginPath();
    g.moveTo(x0, y0);
    g.lineTo(x1, y1);
    g.stroke();
  };
  const top = 3;
  const base = 254;
  for (let v = 0; v < 2; v++) {
    // White spruce: a narrow dark spire, drooping branches loaded with snow.
    {
      const cx = (IMPOSTOR_TILES.spruce + v) * TW + 64;
      line(cx, base - 18, cx, base, 3, hsl(25, 10, 20));
      const maxHw = r.range(19, 24);
      for (let y = top + 6; y < base - 12; y += r.range(2.2, 3.6)) {
        const t = (y - top) / (base - top);
        const hw = maxHw * Math.pow(t, 0.85) * r.range(0.65, 1.08) + 1.5;
        for (const side of [-1, 1]) {
          const len = hw * r.range(0.7, 1.0);
          const droop = len * r.range(0.25, 0.45);
          line(cx, y, cx + side * len, y + droop, r.range(2.2, 3.1), hsl(140, 16, r.range(7, 12)));
          if (r.next() < 0.62) line(cx + side * len * 0.15, y - 1, cx + side * len * r.range(0.4, 0.8), y - 1 + droop * 0.6, r.range(1.5, 2.3), hsl(212, 14, r.range(82, 94)));
        }
      }
      line(cx, top, cx, top + 14, 2.2, hsl(140, 16, 9));
    }
    // Black spruce: thin and ragged, short branches with gaps, a dense club near the top.
    {
      const cx = (IMPOSTOR_TILES.blackspruce + v) * TW + 64 + r.range(-4, 4);
      const lean = r.range(-10, 10);
      const at = (t: number) => cx + lean * (1 - t);
      line(at(1), base, at(0), top, 2.4, hsl(25, 8, 16));
      for (let y = top + 3; y < base - 10; y += r.range(2.4, 4.6)) {
        const t = (y - top) / (base - top);
        if (t > 0.25 && r.next() < 0.22) continue;
        const club = t < 0.22 ? Math.sin((t / 0.22) * Math.PI) * 13 + 3 : 0;
        const hw = Math.max(club, (6 + 14 * t) * r.range(0.35, 1.1));
        const x = at(1 - t);
        for (const side of [-1, 1]) {
          const len = hw * r.range(0.6, 1.0);
          line(x, y, x + side * len, y + len * r.range(0.35, 0.6), r.range(2.0, 3.0), hsl(118, 14, r.range(7, 11)));
          if (r.next() < 0.6) line(x, y - 1, x + side * len * 0.7, y - 1 + len * 0.35, 1.6, hsl(212, 12, r.range(78, 90)));
        }
      }
    }
    // Paper birch: white trunk, a rounded crown of fine reddish-grey twigs.
    {
      const cx = (IMPOSTOR_TILES.birch + v) * TW + 64 + r.range(-3, 3);
      const crownY = top + r.range(70, 90);
      const crownR = r.range(44, 54);
      // Fine twigs are drawn half transparent, so from far away only a faint
      // haze stays over the white limbs (a bare birch, not a dark ball).
      g.globalAlpha = 0.55;
      for (let i = 0; i < 110; i++) {
        const a = r.range(0, Math.PI * 2);
        const d = Math.sqrt(r.next());
        const x = cx + Math.cos(a) * crownR * d;
        const y = crownY + Math.sin(a) * crownR * 1.25 * d;
        const ta = -Math.PI / 2 + r.range(-1.1, 1.1);
        const tl = r.range(6, 16);
        line(x, y, x + Math.cos(ta) * tl, y + Math.sin(ta) * tl, r.range(1.0, 1.5), hsl(14, r.range(8, 14), r.range(40, 52)));
      }
      g.globalAlpha = 1;
      for (let i = 0; i < 6; i++) {
        const y0 = base - r.range(95, 130);
        const a = -Math.PI / 2 + r.range(-0.9, 0.9);
        const len = r.range(70, 110);
        line(cx, y0, cx + Math.cos(a) * len * 0.6, y0 + Math.sin(a) * len, 2.0, hsl(30, 6, 74));
      }
      for (let y = base; y > crownY - 20; y -= 4) {
        const t = (base - y) / (base - crownY);
        line(cx, y, cx, y - 4, 4.6 - t * 2.4, hsl(40, 8, 84));
        if (r.next() < 0.35) line(cx - 1.5, y - 1, cx + 1.5, y - 1, 1.2, hsl(0, 0, 18));
      }
    }
    // Snag: fire-killed spruce, grey and broken, a few dead stubs.
    {
      const cx = (IMPOSTOR_TILES.snag + v) * TW + 64;
      const brk = top + r.range(4, 26);
      for (let y = base; y > brk; y -= 4) {
        const t = (base - y) / (base - brk);
        line(cx, y, cx, y - 4, 4.4 - t * 2.6, hsl(30, 6, r.range(50, 60)));
      }
      for (let i = 0; i < 16; i++) {
        const y = r.range(brk + 10, base - 30);
        const side = r.next() < 0.5 ? -1 : 1;
        const len = r.range(4, 12);
        line(cx, y, cx + side * len, y + len * r.range(0.2, 0.6), 1.6, hsl(30, 5, 48));
      }
    }
  }
  return toTexture(c);
}
