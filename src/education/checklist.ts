/**
 * Winter emergency preparedness checklist. Every line paraphrases a page in
 * SOURCES.md (read 2026-12-18) and links to it. Shown from the main menu and
 * at the end of the survival assessment; players can tick items and print it.
 */
import { SRC, type Source } from './principles';

export interface ChecklistItem {
  id: string;
  text: string;
  sources: Source[];
}

export interface ChecklistSection {
  id: string;
  title: string;
  items: ChecklistItem[];
}

export const CHECKLIST: ChecklistSection[] = [
  {
    id: 'home',
    title: 'At home, before winter',
    items: [
      { id: 'home-water', text: 'Water: at least one gallon per person per day for several days.', sources: [SRC.readyKit, SRC.redcross] },
      { id: 'home-food', text: 'Non-perishable food that needs no cooking.', sources: [SRC.readyKit] },
      { id: 'home-radio', text: 'A battery-powered or hand-crank radio (NOAA Weather Radio) and a flashlight with spare batteries.', sources: [SRC.readyKit, SRC.cdcPrepare] },
      { id: 'home-warm', text: 'A sleeping bag or warm blanket for each person, plus extra warm clothing.', sources: [SRC.readyKit] },
      { id: 'home-firstaid', text: 'A first aid kit and a supply of any medications you need.', sources: [SRC.readyKit, SRC.redcross] },
      { id: 'home-co', text: 'Working carbon monoxide detectors on every level of the home and near sleeping areas.', sources: [SRC.ready, SRC.cdcCO] },
      { id: 'home-whistle', text: 'A whistle to signal for help.', sources: [SRC.readyKit] },
    ],
  },
  {
    id: 'car',
    title: 'In your vehicle',
    items: [
      { id: 'car-warm', text: 'Extra hats, coats, mittens and blankets.', sources: [SRC.cdcPrepare] },
      { id: 'car-tools', text: 'Windshield scraper, shovel, sand or cat litter, jumper cables and a tow rope.', sources: [SRC.cdcPrepare, SRC.ready, SRC.nwsBefore] },
      { id: 'car-light', text: 'Flashlight with spare batteries and a battery radio.', sources: [SRC.cdcPrepare] },
      { id: 'car-food', text: 'Water and high-energy snacks.', sources: [SRC.cdcPrepare, SRC.redcross] },
      { id: 'car-melt', text: 'Waterproof matches and a small can to melt snow for drinking water.', sources: [SRC.cdcPrepare, SRC.nwsBefore] },
      { id: 'car-signal', text: 'A bright colored flag or help sign, or emergency flares.', sources: [SRC.cdcPrepare] },
    ],
  },
  {
    id: 'before-going',
    title: 'Before you head out',
    items: [
      { id: 'go-forecast', text: 'Check the forecast. Know the difference between a Winter Storm Watch and a Warning, and take Blizzard and Extreme Cold Warnings seriously.', sources: [SRC.nwsAlerts, SRC.nwsCold] },
      { id: 'go-plan', text: 'Tell someone where you are going, your route and when you expect to arrive. Ask them to notify authorities if you are late.', sources: [SRC.nwsDuring, SRC.cdcDuring] },
      { id: 'go-layers', text: 'Dress in several loose layers with a water-resistant outer layer, a hat, a scarf or face covering, mittens and water-resistant boots.', sources: [SRC.cdcDuring, SRC.redcross] },
    ],
  },
  {
    id: 'stranded',
    title: 'If you are stranded in a storm',
    items: [
      { id: 'st-stay', text: 'Stay with your vehicle or shelter. In wind-driven snow you can become disoriented quickly.', sources: [SRC.nwsDuring, SRC.cdcDuring] },
      { id: 'st-engine', text: 'In a vehicle, run the engine about 10 minutes each hour for heat, open a window slightly, and keep the exhaust pipe clear of snow.', sources: [SRC.nwsDuring, SRC.cdcDuring] },
      { id: 'st-co', text: 'Never run a generator, grill or camp stove indoors, even with doors and windows open.', sources: [SRC.cdcCO, SRC.redcross] },
      { id: 'st-signal', text: 'Make yourself visible: a bright cloth on the antenna or door, and any signal repeated three times.', sources: [SRC.nwsDuring, SRC.npsSignal] },
      { id: 'st-dry', text: 'Stay dry. Remove layers before you sweat and change out of wet clothing.', sources: [SRC.cdcDuring] },
      { id: 'st-fluids', text: 'Eat, and drink warm non-alcoholic, non-caffeinated fluids. Melt snow before drinking it.', sources: [SRC.cdcDuring, SRC.nwsDuring] },
      { id: 'st-move', text: 'Move arms, legs, fingers and toes to keep blood circulating, but avoid overexertion.', sources: [SRC.nwsDuring, SRC.cdcDuring] },
    ],
  },
  {
    id: 'signs',
    title: 'Know the warning signs',
    items: [
      { id: 'sg-hypo', text: 'Hypothermia: shivering, exhaustion, confusion, fumbling hands, memory loss, slurred speech, drowsiness. Get to warmth, warm the center of the body first, and get medical care.', sources: [SRC.cdcHypo] },
      { id: 'sg-frost', text: 'Frostbite: redness or pain, then white or grayish-yellow, firm or waxy, numb skin. Rewarm gently and do not rub it.', sources: [SRC.cdcFrost] },
      { id: 'sg-co', text: 'Carbon monoxide: headache, dizziness, weakness, upset stomach, vomiting, confusion. Get to fresh air right away.', sources: [SRC.cdcCO, SRC.redcross] },
    ],
  },
];

const KEY = 'bz.checklist.v1';

export function loadChecked(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}

export function saveChecked(s: Set<string>) {
  try {
    localStorage.setItem(KEY, JSON.stringify([...s]));
  } catch {
    /* storage unavailable: ticks last for this session only */
  }
}
