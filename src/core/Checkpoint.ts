/**
 * Checkpoints: one saved point per expedition, kept only in this browser
 * (localStorage; nothing is sent anywhere). The game saves automatically when
 * you wake after a night and when a chapter begins, and Save and Quit in the
 * pause menu saves where you stand (not while the helicopter is in the air,
 * felling a tree, or with the camp stove burning). Continuing rebuilds the
 * expedition's world from its seed, then puts the saved state back on top.
 *
 * Saved: the clock and weather, the pack, body state, decisions so far, the
 * story and repairs, items taken and items set down, trees felled, campfires
 * and set snares.
 * Not saved (they start fresh on continuing): animals and carcasses, and radio
 * lines that were still playing.
 */
export interface Checkpoint {
  /** 2 since the three-day story (2026-12-20); older saves are not loaded. */
  version: 2;
  expeditionId: string;
  seed: number;
  /** What the save point was: "Morning" or the chapter that began. */
  label: string;
  /** Game clock and day, for the menu ("Day 2, 09:10"). */
  clock: string;
  day: number;
  savedAt: string;
  /** System states (plain JSON). */
  data: Record<string, unknown>;
}

const KEY = 'bz.checkpoints.v1';

function readAll(): Record<string, Checkpoint> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

function writeAll(all: Record<string, Checkpoint>): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
    return true;
  } catch {
    return false;
  }
}

export function saveCheckpoint(cp: Checkpoint): boolean {
  const all = readAll();
  all[cp.expeditionId] = cp;
  return writeAll(all);
}

export function loadCheckpoint(expeditionId: string): Checkpoint | null {
  const cp = readAll()[expeditionId];
  return cp && cp.version === 2 ? cp : null;
}

export function clearCheckpoint(expeditionId: string) {
  const all = readAll();
  if (!(expeditionId in all)) return;
  delete all[expeditionId];
  writeAll(all);
}

/** "Day 2, 09:10 · Morning" */
export function describeCheckpoint(cp: Checkpoint): string {
  return `Day ${cp.day}, ${cp.clock} · ${cp.label}`;
}
