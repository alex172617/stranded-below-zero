/**
 * Named expeditions, kept only in this browser (localStorage; nothing is sent
 * anywhere). Each expedition owns a seed, so replaying it rebuilds the same
 * landscape and weather timing and its attempts can be compared.
 */
import { makeSeed, seedLabel } from './Random';
import { clearCheckpoint } from './Checkpoint';

export interface Expedition {
  id: string;
  name: string;
  seed: number;
  created: string;
  lastPlayed: string;
  /** Finished attempts (an assessment was shown). */
  attempts: number;
  lastOutcome?: string;
  lastScore?: number | null;
  best?: number | null;
}

const KEY = 'bz.expeditions.v1';
export const NAME_MAX = 32;
/** Past this many, New Expedition suggests deleting the oldest. */
export const SOFT_LIMIT = 20;
/** No more than this many are kept. */
export const HARD_LIMIT = 30;

function read(): Expedition[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function write(list: Expedition[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* storage unavailable: expeditions last for this session only */
  }
}

/** All expeditions, most recently played first. */
export function loadExpeditions(): Expedition[] {
  return read().sort((a, b) => (a.lastPlayed < b.lastPlayed ? 1 : -1));
}

export function cleanName(name: string): string {
  return name.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
}

/** Why a name cannot be used, or null if it can. `exceptId`: the expedition being renamed. */
export function nameProblem(name: string, exceptId?: string): string | null {
  const n = cleanName(name);
  if (!n) return 'Give your expedition a name.';
  const same = read().find((e) => e.id !== exceptId && e.name.toLowerCase() === n.toLowerCase());
  if (same) return exceptId ? `You already have an expedition called "${same.name}". Choose another name.` : `You already have an expedition called "${same.name}". Replay it from Replay Expedition, or choose another name.`;
  return null;
}

export function createExpedition(name: string, fixedSeed?: number): Expedition {
  const list = read();
  let seed = fixedSeed ?? makeSeed();
  while (fixedSeed === undefined && list.some((e) => e.seed === seed)) seed = makeSeed();
  const now = new Date().toISOString();
  const e: Expedition = { id: `x${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`, name: cleanName(name), seed, created: now, lastPlayed: now, attempts: 0 };
  list.push(e);
  write(list);
  return e;
}

export function getExpedition(id: string): Expedition | null {
  return read().find((e) => e.id === id) ?? null;
}

export function findBySeed(seed: number): Expedition | null {
  return read().find((e) => e.seed === seed) ?? null;
}

/** Marks an expedition as played now. */
export function touchExpedition(id: string) {
  const list = read();
  const e = list.find((x) => x.id === id);
  if (!e) return;
  e.lastPlayed = new Date().toISOString();
  write(list);
}

/** Records a finished attempt. */
export function recordAttempt(id: string, outcome: string, score: number | null) {
  const list = read();
  const e = list.find((x) => x.id === id);
  if (!e) return;
  e.attempts++;
  e.lastOutcome = outcome;
  e.lastScore = score;
  if (score !== null && (e.best === undefined || e.best === null || score > e.best)) e.best = score;
  write(list);
}

/**
 * Players from before expeditions had names: turn the seeds of their saved
 * reports (or the last seed played) into expeditions so they can be replayed.
 */
export function migrateSeeds(reports: { seed: number; date: string; outcome: string; overall: number | null }[], lastSeed: number | null) {
  const list = read();
  if (list.length || (!reports.length && lastSeed === null)) return;
  const seeds = new Map<number, { first: string; last: string; n: number; outcome?: string; score?: number | null; best: number | null }>();
  for (const r of reports) {
    const s = seeds.get(r.seed) ?? { first: r.date, last: r.date, n: 0, best: null };
    s.n++;
    if (r.date < s.first) s.first = r.date;
    if (r.date >= s.last) {
      s.last = r.date;
      s.outcome = r.outcome;
      s.score = r.overall;
    }
    if (r.overall !== null && (s.best === null || r.overall > s.best)) s.best = r.overall;
    seeds.set(r.seed, s);
  }
  if (lastSeed !== null && !seeds.has(lastSeed)) {
    const now = new Date().toISOString();
    seeds.set(lastSeed, { first: now, last: now, n: 0, best: null });
  }
  for (const [seed, s] of seeds) {
    list.push({ id: `m${seed.toString(36)}`, name: `Expedition ${seedLabel(seed)}`, seed, created: s.first, lastPlayed: s.last, attempts: s.n, lastOutcome: s.outcome, lastScore: s.score, best: s.best });
  }
  write(list);
}

export function renameExpedition(id: string, name: string): boolean {
  if (nameProblem(name, id)) return false;
  const list = read();
  const e = list.find((x) => x.id === id);
  if (!e) return false;
  e.name = cleanName(name);
  write(list);
  return true;
}

/** Deletes an expedition and its saved progress (its reports stay in the report history). */
export function deleteExpedition(id: string) {
  write(read().filter((e) => e.id !== id));
  clearCheckpoint(id);
}

/** The expedition played longest ago (the one to suggest deleting). */
export function oldestExpedition(): Expedition | null {
  const list = loadExpeditions();
  return list.length ? list[list.length - 1] : null;
}

const FIRST = ['Long', 'Cold', 'Silent', 'White', 'Iron', 'Last', 'Hollow', 'Blue', 'Frozen', 'Northern', 'Deep', 'Grey', 'Still', 'Bitter', 'Early', 'Second'];
const SECOND = ['Night', 'Ridge', 'Crossing', 'Fork', 'Winter', 'Pass', 'Signal', 'Light', 'Trail', 'Drift', 'Spruce', 'Dawn', 'Thaw', 'Front', 'Watch', 'Fire'];
const PLACES = ['at Caribou Fork', 'on the East Ridge', 'by the Footbridge', 'below the Tower', 'on the Old Survey Path'];

/** A name that is not taken yet, e.g. "Long Night" or "Iron Ridge on the East Ridge". */
export function suggestName(rand: () => number = Math.random): string {
  const pick = <T>(a: T[]) => a[Math.floor(rand() * a.length)];
  for (let i = 0; i < 40; i++) {
    const base = `${pick(FIRST)} ${pick(SECOND)}`;
    const name = rand() < 0.3 ? `${base} ${pick(PLACES)}` : base;
    if (!nameProblem(name) && name.length <= NAME_MAX) return name;
  }
  return `Expedition ${loadExpeditions().length + 1}`;
}

/** The name New Expedition starts with: "Expedition 1", or the next number not taken. */
export function defaultName(): string {
  let n = read().length + 1;
  while (nameProblem(`Expedition ${n}`)) n++;
  return `Expedition ${n}`;
}
