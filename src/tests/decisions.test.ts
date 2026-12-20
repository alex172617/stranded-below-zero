import { describe, expect, it } from 'vitest';
import { EventBus } from '../core/EventBus';
import { DecisionEngine, computeScores, overallScore } from '../decisions/DecisionEngine';
import { DECISIONS, type DecisionType } from '../decisions/catalog';
import type { DecisionContext } from '../decisions/types';
import { PRINCIPLES } from '../education/principles';

function ctx(over: Partial<DecisionContext> = {}): DecisionContext {
  return {
    clock: '16:40',
    elapsedMinutes: 20,
    realSeconds: 100,
    weather: 'overcast',
    snow: 0.2,
    wind: 0.2,
    airC: -8,
    windChillC: -14,
    light: 'day',
    minutesUntilDark: 180,
    location: 'Landing Clearing',
    position: [0, 0],
    health: 100,
    warmth: 80,
    wetness: 10,
    energy: 80,
    hydration: 70,
    frost: 0,
    insulation: 0.8,
    inventory: [],
    sheltered: false,
    stoveLit: false,
    ...over,
  };
}

function engine(c: () => DecisionContext = () => ctx()) {
  return new DecisionEngine(new EventBus(), c);
}

describe('DecisionEngine', () => {
  it('records a decision with a context snapshot, chosen text and alternatives', () => {
    const e = engine(() => ctx({ inventory: ['compass', 'flashlight'] }));
    const r = e.record('gear-check', 'full');
    expect(r.id).toBe('d1');
    expect(r.chosen).toBe(DECISIONS['gear-check'].choices.full);
    expect(r.alternatives).toHaveLength(2);
    expect(r.context.inventory).toEqual(['compass', 'flashlight']);
    expect(r.evaluation.verdict).toBe('strong');
  });

  it('emits decision:recorded and consequence:linked events', () => {
    const bus = new EventBus();
    const seen: string[] = [];
    bus.on('decision:recorded', ({ record }) => seen.push(`rec:${record.id}`));
    bus.on('consequence:linked', ({ decisionId }) => seen.push(`con:${decisionId}`));
    const e = new DecisionEngine(bus, () => ctx());
    const r = e.record('water-source', 'untreated');
    e.link(r.id, 'Stomach cramps (simulated)', 'delayed');
    expect(seen).toEqual(['rec:d1', 'con:d1']);
    expect(r.consequences[0]).toMatchObject({ id: 'd1.1', kind: 'delayed', text: 'Stomach cramps (simulated)' });
  });

  it('ignores consequences for unknown decisions', () => {
    const e = engine();
    e.link('d99', 'nothing');
    e.link(undefined, 'nothing');
    expect(e.records).toHaveLength(0);
  });

  it('is deterministic: same context and choice give the same evaluation', () => {
    const a = engine().record('bridge-crossing', 'unsecured', { warned: true });
    const b = engine().record('bridge-crossing', 'unsecured', { warned: true });
    expect(a.evaluation).toEqual(b.evaluation);
  });

  it('has() and last() find decisions by type and choice', () => {
    const e = engine();
    e.record('route-choice', 'ford', { riverRise: 0.1 });
    e.record('route-choice', 'bridge', { riverRise: 0.1 });
    expect(e.has('route-choice')).toBe(true);
    expect(e.has('route-choice', 'ford')).toBe(true);
    expect(e.has('signal-method')).toBe(false);
    expect(e.last('route-choice')?.id).toBe('d2');
  });

  it('reset() clears records and restarts ids', () => {
    const e = engine();
    e.record('gear-check', 'none');
    e.reset();
    expect(e.records).toHaveLength(0);
    expect(e.record('gear-check', 'none').id).toBe('d1');
  });
});

describe('Context-aware evaluations', () => {
  it('rates untreated water as worse when tablets were carried', () => {
    const withTabs = engine(() => ctx({ inventory: ['tablets'] })).record('water-source', 'untreated');
    const without = engine(() => ctx({ inventory: [] })).record('water-source', 'untreated');
    expect(withTabs.evaluation.verdict).toBe('poor');
    expect(without.evaluation.verdict).toBe('risky');
  });

  it('scores a precise, accurate distress message higher than a vague one', () => {
    const good = engine().record('distress-message', 'sent', { location: 'tower', conditionAccurate: true, need: 'evac' });
    const vague = engine().record('distress-message', 'sent', { location: 'vague', conditionAccurate: false, need: 'evac' });
    expect(good.evaluation.scores.communication).toEqual([4, 4]);
    expect(good.evaluation.verdict).toBe('strong');
    expect(vague.evaluation.scores.communication).toEqual([1, 4]);
    expect(vague.evaluation.verdict).toBe('poor');
  });

  it('treats sheltering from the blizzard as better than continuing into it', () => {
    const blizzard = () => ctx({ weather: 'blizzard', snow: 1, wind: 1.3, windChillC: -24 });
    const shelter = engine(blizzard).record('weather-response', 'sheltered');
    const go = engine(blizzard).record('weather-response', 'continued');
    expect(['strong', 'sound']).toContain(shelter.evaluation.verdict);
    expect(go.evaluation.verdict).toBe('poor');
  });

  it('rewards securing or avoiding the damaged bridge', () => {
    expect(engine().record('bridge-crossing', 'secured').evaluation.verdict).toBe('strong');
    expect(engine().record('bridge-crossing', 'avoided').evaluation.verdict).toBe('sound');
    expect(engine().record('bridge-crossing', 'unsecured').evaluation.verdict).toBe('poor');
  });

  it('every decision type evaluates every listed choice with valid score pairs', () => {
    for (const type of Object.keys(DECISIONS) as DecisionType[]) {
      for (const choice of Object.keys(DECISIONS[type].choices)) {
        const r = engine().record(type, choice, { location: 'tower', conditionAccurate: true, need: 'evac', riverRise: 0, distance: 40, warned: true });
        expect(['strong', 'sound', 'risky', 'poor']).toContain(r.evaluation.verdict);
        expect(r.evaluation.summary.length).toBeGreaterThan(0);
        expect(r.evaluation.rationale.length).toBeGreaterThan(0);
        for (const pair of Object.values(r.evaluation.scores)) {
          const [earned, possible] = pair as [number, number];
          expect(possible).toBeGreaterThan(0);
          expect(earned).toBeGreaterThanOrEqual(0);
          expect(earned).toBeLessThanOrEqual(possible);
        }
      }
    }
  });

  it('rates a camp stove indoors as dangerous and outdoors as safe', () => {
    expect(engine().record('carbon-monoxide', 'outdoors').evaluation.verdict).toBe('strong');
    expect(engine().record('carbon-monoxide', 'indoors').evaluation.verdict).toBe('poor');
    expect(engine().record('carbon-monoxide', 'slept-indoors').evaluation.verdict).toBe('poor');
  });

  it('rates melting snow above eating it', () => {
    const melt = engine().record('water-from-snow', 'melted', { method: 'wood stove' });
    const eat = engine().record('water-from-snow', 'ate-snow');
    expect(['strong', 'sound']).toContain(melt.evaluation.verdict);
    expect(['risky', 'poor']).toContain(eat.evaluation.verdict);
  });

  it('rates a well-prepared night above a cold, unprepared one', () => {
    const good = engine().record('overnight-prep', 'rested', { fuelShare: 1, dry: true, fed: true, watered: true, blanket: true, where: 'cabin' });
    const bad = engine().record('overnight-prep', 'rested', { fuelShare: 0, dry: false, fed: false, watered: false, blanket: false, where: 'hut' });
    const order = ['poor', 'risky', 'sound', 'strong'];
    expect(order.indexOf(good.evaluation.verdict)).toBeGreaterThan(order.indexOf(bad.evaluation.verdict));
  });
});

describe('Scoring', () => {
  it('only counts categories the player actually faced', () => {
    const e = engine(() => ctx({ inventory: ['compass', 'flashlight'] }));
    e.record('gear-check', 'full');
    const scores = computeScores(e.records);
    const resources = scores.find((s) => s.category === 'resources')!;
    expect(resources.score).toBeNull();
    expect(resources.possible).toBe(0);
    const prep = scores.find((s) => s.category === 'preparedness')!;
    expect(prep.score).toBe(100);
    expect(prep.contributors[0].recordId).toBe('d1');
  });

  it('overall is the mean of assessed categories, or null when nothing was assessed', () => {
    expect(overallScore(computeScores([]))).toBeNull();
    const e = engine();
    e.record('signal-method', 'flare'); // communication 2/2
    e.record('water-source', 'untreated'); // resources 0/2
    expect(overallScore(computeScores(e.records))).toBe(50);
  });
});

describe('Bear and hunting decisions', () => {
  it('running from the bear is poor; backing away is strong', () => {
    const ctx = {} as never;
    expect(DECISIONS['bear-encounter'].evaluate(ctx, 'ran').verdict).toBe('poor');
    expect(DECISIONS['bear-encounter'].evaluate(ctx, 'backed-away').verdict).toBe('strong');
    expect(DECISIONS['bear-encounter'].evaluate(ctx, 'played-dead').verdict).toBe('sound');
    expect(DECISIONS['bear-encounter'].evaluate(ctx, 'fought-back').verdict).toBe('sound');
    expect(DECISIONS['bear-encounter'].evaluate(ctx, 'fought').verdict).toBe('risky');
  });

  it('moose: giving space beats getting away, which beats curling up, which beats struggling', () => {
    const ctx = {} as never;
    const v = (c: string) => DECISIONS['moose-encounter'].evaluate(ctx, c).verdict;
    expect([v('gave-space'), v('took-cover'), v('curled-up'), v('charged')]).toEqual(['strong', 'sound', 'risky', 'poor']);
  });

  it('a clean shot is strong up close and only sound past 200 yards; a wounding shot is poor', () => {
    const ctx = {} as never;
    expect(DECISIONS['hunt-shot'].evaluate(ctx, 'clean', { distance: 90 }).verdict).toBe('strong');
    expect(DECISIONS['hunt-shot'].evaluate(ctx, 'clean', { distance: 240 }).verdict).toBe('sound');
    expect(DECISIONS['hunt-shot'].evaluate(ctx, 'wounded', { distance: 90 }).verdict).toBe('poor');
  });
});

describe('Educational content integrity', () => {
  it('every principle referenced by a decision exists and cites at least one https source', () => {
    const ids = new Set(Object.keys(PRINCIPLES));
    for (const def of Object.values(DECISIONS)) {
      for (const pid of def.principles) expect(ids.has(pid), `missing principle ${pid}`).toBe(true);
    }
    for (const p of Object.values(PRINCIPLES)) {
      expect(p.sources.length, p.id).toBeGreaterThan(0);
      for (const s of p.sources) expect(s.url.startsWith('https://'), s.url).toBe(true);
    }
  });
});
