/** Data model for the Decision Engine. */

export type Category = 'preparedness' | 'warmth' | 'shelter' | 'resources' | 'hazards' | 'communication';

export const CATEGORIES: { id: Category; label: string; blurb: string }[] = [
  { id: 'preparedness', label: 'Preparedness', blurb: 'Winter clothing, light and emergency supplies.' },
  { id: 'warmth', label: 'Staying warm and dry', blurb: 'Layers, wetness, cold and frostbite.' },
  { id: 'shelter', label: 'Shelter and storm decisions', blurb: 'When to stay put, when to move, getting through the night.' },
  { id: 'resources', label: 'Water, food and fuel', blurb: 'Using limited supplies well.' },
  { id: 'hazards', label: 'Hazard awareness', blurb: 'Carbon monoxide, cold water, unsafe structures, getting lost.' },
  { id: 'communication', label: 'Calling for help', blurb: 'The distress call and being found.' },
];

export type Verdict = 'strong' | 'sound' | 'risky' | 'poor';

export interface DecisionContext {
  clock: string;
  elapsedMinutes: number;
  realSeconds: number;
  weather: string;
  /** Snowfall 0..1. */
  snow: number;
  /** Wind 0..1.5. */
  wind: number;
  airC: number;
  windChillC: number;
  light: 'day' | 'dusk' | 'dark';
  minutesUntilDark: number;
  location: string;
  position: [number, number];
  health: number;
  warmth: number;
  wetness: number;
  energy: number;
  hydration: number;
  /** Frostbite risk 0..100 (simulated). */
  frost: number;
  /** Clothing insulation 0..1. */
  insulation: number;
  inventory: string[];
  sheltered: boolean;
  stoveLit: boolean;
}

export interface Consequence {
  id: string;
  realSeconds: number;
  clock: string;
  kind: 'immediate' | 'delayed';
  text: string;
}

export interface Evaluation {
  verdict: Verdict;
  /** One line: what happened. */
  summary: string;
  /** Why this was good or bad in this specific context. */
  rationale: string;
  /** What would have been better here (if anything). */
  improvement?: string;
  /** Category points: [earned, possible]. */
  scores: Partial<Record<Category, [number, number]>>;
}

export interface DecisionRecord {
  id: string;
  type: string;
  title: string;
  chosen: string;
  alternatives: string[];
  context: DecisionContext;
  evaluation: Evaluation;
  principles: string[];
  consequences: Consequence[];
}

export interface CategoryScore {
  category: Category;
  earned: number;
  possible: number;
  /** 0–100, or null when no relevant decision occurred. */
  score: number | null;
  contributors: { recordId: string; title: string; earned: number; possible: number }[];
}
