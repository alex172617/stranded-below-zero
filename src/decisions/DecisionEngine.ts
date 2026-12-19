/**
 * The Decision Engine records meaningful choices together with the full
 * situation in which they were made, evaluates them in context using
 * deterministic, explainable rules (see catalog.ts), and links later
 * consequences back to the decisions that caused them.
 *
 * Scores are never invented: each category score is the sum of points earned
 * across recorded decisions divided by the points that were possible in the
 * situations the player actually encountered.
 */
import type { EventBus } from '../core/EventBus';
import type { Category, CategoryScore, Consequence, DecisionContext, DecisionRecord } from './types';
import { CATEGORIES } from './types';
import { DECISIONS, type DecisionType, type DecisionDef } from './catalog';

export class DecisionEngine {
  readonly records: DecisionRecord[] = [];
  private counter = 0;
  /** Free-form tags systems can set to explain causality ("wet-from" → decision id). */
  readonly causes = new Map<string, string>();

  constructor(private bus: EventBus, private context: () => DecisionContext) {}

  reset() {
    this.records.length = 0;
    this.causes.clear();
    this.counter = 0;
  }

  /** Plain data for a checkpoint. */
  snapshot() {
    return { records: JSON.parse(JSON.stringify(this.records)) as DecisionRecord[], counter: this.counter, causes: [...this.causes] };
  }

  restore(s: ReturnType<DecisionEngine['snapshot']>) {
    this.reset();
    this.records.push(...s.records);
    this.counter = s.counter;
    for (const [k, v] of s.causes) this.causes.set(k, v);
  }

  /**
   * Records a decision. `extra` carries situation details the evaluator needs
   * (e.g. whether the bridge warning had been read).
   */
  record<T extends DecisionType>(type: T, choice: string, extra: Record<string, unknown> = {}): DecisionRecord {
    const def: DecisionDef = DECISIONS[type];
    const ctx = this.context();
    const evaluation = def.evaluate(ctx, choice, extra);
    const rec: DecisionRecord = {
      id: `d${++this.counter}`,
      type,
      title: def.title,
      chosen: def.choices[choice] ?? choice,
      alternatives: Object.entries(def.choices)
        .filter(([k]) => k !== choice)
        .map(([, v]) => v),
      context: ctx,
      evaluation,
      principles: def.principles,
      consequences: [],
    };
    this.records.push(rec);
    this.bus.emit('decision:recorded', { record: rec });
    return rec;
  }

  /** Attaches a consequence to an earlier decision. */
  link(decisionId: string | undefined, text: string, kind: Consequence['kind'] = 'delayed'): void {
    if (!decisionId) return;
    const rec = this.records.find((r) => r.id === decisionId);
    if (!rec) return;
    const ctx = this.context();
    const c: Consequence = { id: `${decisionId}.${rec.consequences.length + 1}`, realSeconds: ctx.realSeconds, clock: ctx.clock, kind, text };
    rec.consequences.push(c);
    this.bus.emit('consequence:linked', { decisionId, consequence: c });
  }

  has(type: DecisionType, choice?: string): boolean {
    return this.records.some((r) => r.type === type && (choice === undefined || r.chosen === (DECISIONS[type] as DecisionDef).choices[choice]));
  }

  last(type: DecisionType): DecisionRecord | undefined {
    for (let i = this.records.length - 1; i >= 0; i--) if (this.records[i].type === type) return this.records[i];
    return undefined;
  }

  scores(): CategoryScore[] {
    return computeScores(this.records);
  }
}

export function computeScores(records: DecisionRecord[]): CategoryScore[] {
  return CATEGORIES.map(({ id }) => {
    let earned = 0;
    let possible = 0;
    const contributors: CategoryScore['contributors'] = [];
    for (const r of records) {
      const s = r.evaluation.scores[id as Category];
      if (!s) continue;
      earned += s[0];
      possible += s[1];
      contributors.push({ recordId: r.id, title: r.title, earned: s[0], possible: s[1] });
    }
    return { category: id, earned, possible, score: possible > 0 ? Math.round((100 * earned) / possible) : null, contributors };
  });
}

/** Overall rating: mean of assessed categories (null if none assessed). */
export function overallScore(scores: CategoryScore[]): number | null {
  const assessed = scores.filter((s) => s.score !== null);
  if (!assessed.length) return null;
  return Math.round(assessed.reduce((a, s) => a + (s.score as number), 0) / assessed.length);
}
