import { beforeEach, describe, expect, it } from 'vitest';

// A minimal in-memory localStorage (the tests run in Node).
const store = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
};

const { createExpedition, renameExpedition, deleteExpedition, nameProblem, suggestName, loadExpeditions, NAME_MAX } = await import('../core/Expeditions');
const { saveCheckpoint, loadCheckpoint, clearCheckpoint, describeCheckpoint } = await import('../core/Checkpoint');

const cp = (expeditionId: string) => ({ version: 2 as const, expeditionId, seed: 7, label: 'Morning', clock: '09:10', day: 2, savedAt: new Date().toISOString(), data: { x: 1 } });

describe('Expeditions and saves', () => {
  beforeEach(() => store.clear());

  it('renames an expedition, refusing a name already in use', () => {
    const a = createExpedition('First Winter');
    createExpedition('Long Night');
    expect(renameExpedition(a.id, 'long night')).toBe(false);
    expect(nameProblem('First Winter', a.id)).toBeNull(); // its own name is fine
    expect(renameExpedition(a.id, '  Iron   Ridge ')).toBe(true);
    expect(loadExpeditions().map((e) => e.name)).toContain('Iron Ridge');
  });

  it('keeps one checkpoint per expedition and deletes it with the expedition', () => {
    const a = createExpedition('First Winter');
    expect(saveCheckpoint(cp(a.id))).toBe(true);
    saveCheckpoint({ ...cp(a.id), label: 'Restore Communications', clock: '11:40' });
    expect(loadCheckpoint(a.id)?.label).toBe('Restore Communications');
    expect(describeCheckpoint(loadCheckpoint(a.id)!)).toBe('Day 2, 11:40 · Restore Communications');
    deleteExpedition(a.id);
    expect(loadCheckpoint(a.id)).toBeNull();
    expect(loadExpeditions()).toHaveLength(0);
  });

  it('clears a checkpoint on its own', () => {
    const a = createExpedition('First Winter');
    saveCheckpoint(cp(a.id));
    clearCheckpoint(a.id);
    expect(loadCheckpoint(a.id)).toBeNull();
  });

  it('suggests names that are free and short enough', () => {
    let i = 0;
    const seq = [0, 0, 0.9, 0, 0, 0.9, 0.5, 0.5, 0.9];
    const rand = () => seq[i++ % seq.length];
    const first = suggestName(rand);
    createExpedition(first);
    const second = suggestName(rand);
    expect(second).not.toBe(first);
    for (let k = 0; k < 50; k++) {
      const n = suggestName();
      expect(n.length).toBeLessThanOrEqual(NAME_MAX);
      expect(nameProblem(n)).toBeNull();
    }
  });
});
