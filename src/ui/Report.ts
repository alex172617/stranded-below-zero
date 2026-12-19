/**
 * Personalized expedition report. Everything shown is derived from recorded
 * gameplay: the route, the decisions and their context, linked consequences,
 * and category scores computed by the Decision Engine. Reports are stored
 * locally (no network) so replays of the same expedition can be compared.
 */
import { h } from './dom';
import type { DecisionRecord, CategoryScore, Verdict } from '../decisions/types';
import { CATEGORIES } from '../decisions/types';
import { PRINCIPLES, DISCLAIMER } from '../education/principles';
import { MapRenderer, type RoutePoint, type MapMarker } from './MapRenderer';
import { seedLabel } from '../core/Random';
import { ITEMS } from '../inventory/Items';
import { buildChecklist } from './Checklist';

export interface ExpeditionReport {
  version: 1;
  seed: number;
  /** The expedition's name (stays on this device: left out of exports). */
  expedition?: string;
  date: string;
  outcome: 'rescued' | 'sheltered' | 'self-rescue' | 'failed' | 'abandoned';
  cause: string;
  realSeconds: number;
  gameStart: string;
  gameEnd: string;
  distance: number;
  landmarks: string[];
  landmarkTotal: number;
  objectives: string[];
  objectiveTotal: number;
  consumed: { item: string; count: number }[];
  records: DecisionRecord[];
  scores: CategoryScore[];
  overall: number | null;
  route: RoutePoint[];
  finalVitals: { health: number; warmth: number; wetness: number; energy: number; hydration: number; frost?: number };
}

const KEY = 'bz.reports.v1';

export function saveReport(r: ExpeditionReport) {
  try {
    const all = loadReports();
    all.push(r);
    while (all.length > 20) all.shift();
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* storage unavailable */
  }
}

export function loadReports(): ExpeditionReport[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]');
  } catch {
    return [];
  }
}

export function previousFor(seed: number, before: string): ExpeditionReport | null {
  const list = loadReports().filter((r) => r.seed === seed && r.date < before);
  return list.length ? list[list.length - 1] : null;
}

/** Checklist lines most relevant to a poor or risky decision of each type. */
const CHECKLIST_FOR: Record<string, string[]> = {
  'gear-check': ['go-layers', 'car-warm', 'car-light'],
  'weather-response': ['go-forecast', 'st-stay'],
  'stay-or-go': ['st-stay', 'go-plan'],
  'overnight-prep': ['home-warm', 'st-dry', 'st-fluids'],
  'carbon-monoxide': ['st-co', 'sg-co', 'home-co'],
  'water-from-snow': ['car-melt', 'st-fluids'],
  'water-source': ['home-water', 'car-melt'],
  'wet-response': ['st-dry', 'go-layers'],
  'cold-response': ['sg-hypo', 'st-dry'],
  'frostbite-response': ['sg-frost', 'go-layers'],
  overexertion: ['st-move'],
  'darkness-prep': ['car-light', 'home-radio'],
  'off-route': ['go-plan'],
  'distress-message': ['go-plan', 'st-signal'],
  'signal-method': ['st-signal', 'car-signal', 'home-whistle'],
};

const VERDICT_LABEL: Record<Verdict, string> = { strong: 'Strong', sound: 'Sound', risky: 'Risky', poor: 'Poor' };
const VERDICT_COLOR: Record<Verdict, string> = { strong: '#8fc4d6', sound: '#c9dbe6', risky: '#d9b25c', poor: '#e0703a' };

const fmtDuration = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export interface ReportActions {
  /** Continue from the expedition's last checkpoint (offered after a loss or quitting). */
  continueFrom?: { label: string; go: () => void };
  replay: () => void;
  newExpedition: () => void;
  menu: () => void;
}

export function buildReport(r: ExpeditionReport, map: MapRenderer, actions: ReportActions): HTMLElement {
  const prev = previousFor(r.seed, r.date);
  const markers: MapMarker[] = r.records.map((rec, i) => ({ x: rec.context.position[0], z: rec.context.position[1], label: String(i + 1), color: VERDICT_COLOR[rec.evaluation.verdict], id: rec.id }));
  const canvas = map.routeMap(r.route, markers, 1000);
  const mapHost = h('div', { class: 'route' }, canvas);
  const redraw = (hl?: string) => {
    const c = map.routeMap(r.route, markers, 1000, hl);
    mapHost.replaceChildren(c);
  };

  const outcomeText = ({ rescued: 'Rescued', sheltered: 'Sheltered', 'self-rescue': 'Self-Rescue', failed: 'Lost', abandoned: 'Expedition Abandoned' } as const)[r.outcome] ?? r.outcome;
  const survived = r.outcome === 'rescued' || r.outcome === 'sheltered' || r.outcome === 'self-rescue';
  const header = h(
    'header',
    {},
    h('div', {}, h('div', { class: 'eyebrow' }, `Survival assessment · ${r.expedition ? `Expedition ${r.expedition}` : `Seed ${seedLabel(r.seed)}`} · ${new Date(r.date).toLocaleString()}`), h('h1', { class: `outcome ${survived ? '' : 'failed'}` }, outcomeText), h('div', { class: 'cause' }, r.cause)),
    h(
      'div',
      { style: 'text-align:right' },
      h('div', { class: 'eyebrow' }, 'Preparedness score'),
      h('div', { class: 'score-big' }, r.overall === null ? '—' : String(r.overall), h('span', {}, ' / 100')),
      h('div', { class: 'compare' }, `Based on ${r.records.length} assessed decision${r.records.length === 1 ? '' : 's'}`),
      h('div', { class: 'compare' }, prev ? `Previous attempt on this expedition: ${prev.overall ?? '—'} (${prev.outcome})` : 'First attempt on this expedition'),
    ),
  );

  const stats = h(
    'div',
    { class: 'stats' },
    stat('Time survived', fmtDuration(r.realSeconds), `${r.gameStart} – ${r.gameEnd} in-game`),
    stat('Distance', `${(r.distance / 1000).toFixed(2)} km`, 'on foot'),
    stat('Locations', `${r.landmarks.length}/${r.landmarkTotal}`, r.landmarks.slice(0, 3).join(', ') + (r.landmarks.length > 3 ? '…' : '')),
    stat('Objectives', `${r.objectives.length}/${r.objectiveTotal}`, 'completed'),
    stat('Decisions', String(r.records.length), `${r.records.filter((x) => x.evaluation.verdict === 'strong' || x.evaluation.verdict === 'sound').length} sound or strong`),
  );

  // Categories
  const cats = h('div', {});
  for (const c of r.scores) {
    const meta = CATEGORIES.find((x) => x.id === c.category)!;
    const p = prev?.scores.find((x) => x.category === c.category);
    const delta = c.score !== null && p && p.score !== null ? c.score - p.score : null;
    const el = h(
      'div',
      { class: `cat ${c.score === null ? 'na' : ''}`, onclick: () => el.classList.toggle('open'), title: 'Click for details' },
      h('div', { class: 'top' }, h('div', { class: 'nm' }, meta.label), h('div', { class: `delta ${delta !== null ? (delta > 0 ? 'up' : delta < 0 ? 'down' : '') : ''}` }, delta === null ? '' : `${delta > 0 ? '+' : ''}${delta}`), h('div', { class: 'sc' }, c.score === null ? 'not assessed' : String(c.score))),
      h('div', { class: 'bar' }, h('div', { style: `width:${c.score ?? 0}%` }), p && p.score !== null ? h('div', { class: 'prev', style: `left:${p.score}%` }) : null),
      h('div', { class: 'why' }, c.contributors.length ? `${meta.blurb} Based on: ${c.contributors.map((k) => `${k.title} (${k.earned}/${k.possible})`).join('; ')}.` : `${meta.blurb} No decision in this category came up during this expedition.`),
    );
    cats.append(el);
  }

  // Timeline
  const timeline = h('div', { class: 'timeline' });
  r.records.forEach((rec, i) => {
    const v = rec.evaluation.verdict;
    const ctx = rec.context;
    const more = h(
      'div',
      { class: 'more' },
      h('div', { class: 'ctx' }, `${ctx.clock}`, ctx.weather, `light: ${ctx.light}`, `near ${ctx.location}`, `health ${Math.round(ctx.health)}`, `warmth ${Math.round(ctx.warmth)}`, `wet ${Math.round(ctx.wetness)}`, `${Math.max(0, Math.round(ctx.minutesUntilDark))} min until dark`),
      h('h5', {}, 'Why'),
      h('p', {}, rec.evaluation.rationale),
      rec.evaluation.improvement ? h('h5', {}, 'Better option here') : null,
      rec.evaluation.improvement ? h('p', {}, rec.evaluation.improvement) : null,
      h('h5', {}, 'Choice'),
      h('ul', {}, h('li', {}, h('b', {}, 'Chosen: '), rec.chosen), ...rec.alternatives.map((a) => h('li', {}, 'Alternative: ', a))),
      rec.consequences.length ? h('h5', {}, 'Consequences') : null,
      rec.consequences.length ? h('ul', {}, ...rec.consequences.map((c) => h('li', {}, `${c.clock} · ${c.text}`))) : null,
      h('h5', {}, 'Real-world principle'),
      ...rec.principles.map((pid) => {
        const p = PRINCIPLES[pid];
        if (!p) return null;
        return h(
          'div',
          { class: 'principle' },
          h('div', { class: 'pt' }, p.title),
          h('p', {}, p.claim),
          h('div', { class: 'src' }, 'Source: ', ...p.sources.flatMap((s, k) => [k ? ' · ' : '', h('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer' }, `${s.publisher}, “${s.title}”`)])),
          h('div', { class: 'gn' }, `In this simulation: ${p.gameNote}`),
        );
      }),
    );
    const item = h(
      'div',
      { class: `tl-item ${v}` },
      h('div', { class: 'dot' }),
      h('div', { class: 'when' }, `#${i + 1} · ${ctx.clock} · ${fmtDuration(ctx.realSeconds)} into the expedition`),
      h('div', { class: 'ttl', onclick: () => { item.classList.toggle('open'); timeline.querySelectorAll('.tl-item').forEach((x) => x !== item && x.classList.remove('hl')); item.classList.toggle('hl', item.classList.contains('open')); redraw(item.classList.contains('open') ? rec.id : undefined); } }, rec.title, h('span', { class: 'v' }, VERDICT_LABEL[v])),
      h('div', { class: 'sum' }, rec.evaluation.summary),
      more,
    );
    timeline.append(item);
  });
  if (!r.records.length) timeline.append(h('p', { style: 'color:var(--muted)' }, 'No significant decisions were recorded before the expedition ended.'));

  const good = r.records.filter((x) => x.evaluation.verdict === 'strong' || x.evaluation.verdict === 'sound');
  const bad = r.records.filter((x) => x.evaluation.verdict === 'poor' || x.evaluation.verdict === 'risky');
  // One suggestion per decision type (the most recent), without repeats.
  const byType = new Map<string, string>();
  for (const x of r.records) if (x.evaluation.improvement) byType.set(x.type, x.evaluation.improvement);
  const improvements = [...new Set(byType.values())];
  const list = (items: string[], empty: string) => (items.length ? h('ul', {}, ...items.map((t) => h('li', {}, t))) : h('p', { style: 'color:var(--muted);font-size:13px' }, empty));

  const consumed = r.consumed.length ? r.consumed.map((c) => `${ITEMS[c.item]?.name ?? c.item} ×${c.count}`) : [];

  const exportBtn = h('button', { class: 'btn-line', onclick: () => exportJSON(r) }, 'Export report (JSON)');

  return h(
    'div',
    { class: 'report-wrap interactive' },
    h(
      'div',
      { class: 'report' },
      header,
      stats,
      h('div', { class: 'grid2' }, h('div', {}, h('h2', { class: 'section' }, 'Route'), mapHost, h('div', { class: 'legend' }, h('span', {}, h('i', { style: 'background:#2e4f3b' }), 'Start'), h('span', {}, h('i', { style: 'border:2px solid #d9733b' }), 'End'), h('span', {}, h('i', { style: `background:${VERDICT_COLOR.strong};transform:rotate(45deg)` }), 'Strong / sound'), h('span', {}, h('i', { style: `background:${VERDICT_COLOR.risky};transform:rotate(45deg)` }), 'Risky'), h('span', {}, h('i', { style: `background:${VERDICT_COLOR.poor};transform:rotate(45deg)` }), 'Poor'), h('span', {}, 'Line shades from green to orange over time'))), h('div', {}, h('h2', { class: 'section' }, 'Score by area'), cats, h('p', { class: 'compare', style: 'margin-top:12px' }, 'Each score is the points earned out of the points possible in the situations you actually faced. Click a category to see which decisions it was based on.'))),
      h('h2', { class: 'section' }, 'Decision timeline'),
      h('p', { class: 'compare', style: 'margin:-6px 0 12px' }, 'Click a decision to see the conditions at that moment, the alternatives, what it led to, and the real-world principle behind it. Its marker is highlighted on the map.'),
      h('div', { class: 'key2' }, h('div', { class: 'k real' }, h('b', {}, 'Real-world guidance'), ' is paraphrased from FEMA/Ready.gov, the National Weather Service, the CDC, the American Red Cross and the National Park Service, with a link to each page.'), h('div', { class: 'k game' }, h('b', {}, 'In this simulation'), ' marks a game mechanic: a simplified rule that makes the guidance playable. Game numbers are not medical predictions.')),
      timeline,
      h('div', { class: 'cols3', style: 'margin-top:30px' },
        h('div', {}, h('h2', { class: 'section' }, 'What you did well'), list(good.map((x) => x.evaluation.summary), 'No positive decisions were recorded this time.')),
        h('div', {}, h('h2', { class: 'section' }, 'What put you at risk'), list(bad.map((x) => x.evaluation.summary), 'No avoidable mistakes were recorded.')),
        h('div', {}, h('h2', { class: 'section' }, 'What to do differently'), list(improvements, 'Keep doing what you did.')),
      ),
      h('div', { class: 'cols3' },
        h('div', {}, h('h2', { class: 'section' }, 'Resources used'), list(consumed, 'No consumables used.')),
        h('div', {}, h('h2', { class: 'section' }, 'Condition at the end'), list([`Health ${Math.round(r.finalVitals.health)}`, `Body heat ${Math.round(r.finalVitals.warmth)}`, `Wetness ${Math.round(r.finalVitals.wetness)}`, `Energy ${Math.round(r.finalVitals.energy)}`, `Hydration ${Math.round(r.finalVitals.hydration)}`, ...(r.finalVitals.frost !== undefined ? [`Frostbite risk ${Math.round(r.finalVitals.frost)}`] : [])], '')),
        h('div', {}, h('h2', { class: 'section' }, 'Locations discovered'), list(r.landmarks, 'None.')),
      ),
      h('h2', { class: 'section', style: 'margin-top:34px' }, 'Winter preparedness checklist'),
      h('p', { class: 'compare', style: 'margin:-6px 0 14px' }, bad.length ? 'Highlighted lines relate to the decisions that put you at risk in this run.' : 'Take this with you: the real-world version of what the game practiced.'),
      buildChecklist({ highlight: new Set(bad.flatMap((x) => CHECKLIST_FOR[x.type] ?? [])) }),
      h('div', { class: 'actions' },
        actions.continueFrom ? h('button', { class: 'btn-line primary', onclick: actions.continueFrom.go }, `Continue from ${actions.continueFrom.label}`) : null,
        h('button', { class: `btn-line ${actions.continueFrom ? '' : 'primary'}`, onclick: actions.replay }, actions.continueFrom ? 'Start this expedition over' : 'Replay this expedition'),
        h('button', { class: 'btn-line', onclick: actions.newExpedition }, 'New expedition'),
        exportBtn,
        h('button', { class: 'btn-line', onclick: actions.menu }, 'Main menu'),
      ),
      h('p', { class: 'disclaimer' }, DISCLAIMER, ' The preparedness score reflects decisions inside this simulation only. It does not measure real-world competence or readiness.'),
    ),
  );
}

function stat(label: string, v: string, sub: string) {
  return h('div', { class: 'stat' }, h('div', { class: 'eyebrow' }, label), h('div', { class: 'v' }, v), h('div', { class: 's' }, sub));
}

function exportJSON(r: ExpeditionReport) {
  // Anonymous: contains no names, accounts or device identifiers.
  // The expedition name is free text typed by the player, so it is left out.
  const { expedition: _name, ...anon } = r;
  const blob = new Blob([JSON.stringify(anon, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `stranded-below-zero-report-${seedLabel(r.seed)}-${r.date.slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
