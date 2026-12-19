/** Deterministic, seedable random numbers (mulberry32) and hashing helpers. */

export function hashString(s: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function hash2(x: number, y: number, seed = 0): number {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export class Random {
  private s: number;
  constructor(seed: number) {
    this.s = seed >>> 0 || 0x9e3779b9;
  }
  /** Uniform float in [0, 1). */
  next(): number {
    let t = (this.s = (this.s + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(min: number, max: number): number {
    return min + (max - min) * this.next();
  }
  int(min: number, maxInclusive: number): number {
    return Math.floor(this.range(min, maxInclusive + 1));
  }
  pick<T>(arr: readonly T[]): T {
    return arr[Math.floor(this.next() * arr.length)];
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
  /** Approximately normal distribution (sum of uniforms). */
  gauss(mean = 0, sd = 1): number {
    return mean + sd * (this.next() + this.next() + this.next() + this.next() - 2) * 1.2247;
  }
  fork(salt: string): Random {
    return new Random((this.s ^ hashString(salt)) >>> 0);
  }
}

export function makeSeed(): number {
  return (Math.random() * 0xffffffff) >>> 0;
}

export function seedLabel(seed: number): string {
  return seed.toString(36).toUpperCase().padStart(7, '0');
}

export function parseSeedLabel(label: string): number | null {
  const t = label.trim().toLowerCase();
  if (!/^[0-9a-z]{1,8}$/.test(t)) return null;
  const n = parseInt(t, 36);
  return Number.isFinite(n) ? n >>> 0 : null;
}
