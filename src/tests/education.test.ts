import { describe, expect, it } from 'vitest';
import { CHECKLIST } from '../education/checklist';
import { PRINCIPLES, SRC } from '../education/principles';

import sourcesMd from '../../SOURCES.md?raw';

describe('Winter preparedness checklist', () => {
  it('has unique ids and at least one https source per line', () => {
    const ids = new Set<string>();
    for (const sec of CHECKLIST) {
      expect(sec.items.length, sec.id).toBeGreaterThan(0);
      for (const it of sec.items) {
        expect(ids.has(it.id), `duplicate ${it.id}`).toBe(false);
        ids.add(it.id);
        expect(it.sources.length, it.id).toBeGreaterThan(0);
        for (const s of it.sources) expect(s.url.startsWith('https://'), s.url).toBe(true);
      }
    }
  });
});

describe('Sources', () => {
  it('every cited page is listed in SOURCES.md', () => {
    for (const s of Object.values(SRC)) expect(sourcesMd.includes(s.url), `${s.url} missing from SOURCES.md`).toBe(true);
  });

  it('covers the agencies the brief asks for', () => {
    const publishers = new Set(Object.values(SRC).map((s) => s.publisher));
    const all = [...publishers].join(' | ');
    for (const name of ['Ready.gov', 'National Weather Service', 'Red Cross']) expect(all.includes(name), `${name} in ${all}`).toBe(true);
  });

  it('every principle says what is a game mechanic', () => {
    for (const p of Object.values(PRINCIPLES)) expect(p.gameNote.length, p.id).toBeGreaterThan(10);
  });
});
