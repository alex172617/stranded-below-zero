/**
 * In-game HUD: minimal crosshair, contextual prompt, objective, clock and
 * conditions, survival vitals (text labels + icons, so they don't rely on
 * colour alone), stamina, compass tape, captions and notifications. Vitals
 * fade when everything is fine so the player looks at the world. The pack
 * hotbar (bottom right) shows carried items in numbered slots; keys 1–9 use them.
 */
import { h, icon } from './dom';
import { CARRY_CAPACITY, MAX_CARRY } from '../inventory/Items';

export interface VitalsView {
  health: number;
  warmth: number;
  wetness: number;
  energy: number;
  hydration: number;
  stamina: number;
  /** Frostbite risk 0..100. */
  frost: number;
}

/** One filled hotbar slot. */
export interface HotbarItem {
  id: string;
  name: string;
  /** Small text in the corner: a stack count, litres, or charge. */
  badge: string;
  /** Lit border, e.g. the flashlight while it is on. */
  active: boolean;
  /** The item in your hand (a second press of its number uses it). */
  selected: boolean;
}

export const HOTBAR_SLOTS = 9;

/** One line of an objective checklist. */
export interface ObjectiveStep {
  label: string;
  /** Shown dimmer after the label (where to find something, how much is left). */
  detail?: string;
  done?: boolean;
  /** 'check' (default): a task to tick off; 'option': one of several ways forward. */
  kind?: 'check' | 'option';
  /** Indented under the option above it. */
  sub?: boolean;
}

export class Hud {
  readonly el: HTMLDivElement;
  private crosshair: HTMLDivElement;
  private prompt: HTMLDivElement;
  private objective: HTMLDivElement;
  private objSteps: HTMLUListElement;
  private objKey = '';
  private objChapter: HTMLDivElement;
  private objText: HTMLDivElement;
  private objHint: HTMLDivElement;
  private objWhy: HTMLDivElement;
  private clockTime: HTMLDivElement;
  private clockCond: HTMLDivElement;
  private vitals: Record<string, { row: HTMLDivElement; fill: HTMLDivElement; num: HTMLDivElement }> = {};
  private stamina: HTMLDivElement;
  private staminaFill: HTMLDivElement;
  private notices: HTMLDivElement;
  private captions: HTMLDivElement;
  private compass: HTMLDivElement;
  private compassStrip: HTMLDivElement;
  private compassDeg: HTMLDivElement;
  private fps: HTMLDivElement;
  private temp: HTMLDivElement;
  private tempFeels: HTMLDivElement;
  private insul: HTMLDivElement;
  private frostWarn: HTMLDivElement;
  private frostOverlay: HTMLDivElement;
  /** The view through the rifle scope: a round field ringed in black, with a duplex reticle. */
  private scope: HTMLDivElement;
  private hotbar: HTMLDivElement;
  private hotbarSlots: HTMLDivElement[] = [];
  private hotbarMore: HTMLSpanElement;
  /** What you are wearing (it takes no slot). */
  private hotbarWorn: HTMLSpanElement;
  private hotbarKey = '';
  subtitles = true;
  private guideEl: HTMLDivElement;
  private guideTimer = 0;

  constructor(root: HTMLElement) {
    this.crosshair = h('div', { class: 'crosshair' });
    this.prompt = h('div', { class: 'prompt hidden' });
    this.objChapter = h('div', { class: 'chapter' });
    this.objText = h('div', { class: 'text' });
    this.objHint = h('div', { class: 'hint' });
    this.objWhy = h('div', { class: 'why' });
    this.objSteps = h('ul', { class: 'steps' });
    this.objective = h('div', { class: 'objective' }, this.objChapter, this.objText, this.objWhy, this.objSteps, this.objHint);
    this.clockTime = h('div', { class: 'time' });
    this.clockCond = h('div', { class: 'cond' });
    this.temp = h('div', { class: 'temp' });
    this.tempFeels = h('div', { class: 'feels' });
    this.insul = h('div', { class: 'insul' });
    const clock = h('div', { class: 'clock', title: 'Wristwatch and thermometer' }, this.clockTime, this.clockCond, h('div', { class: 'thermo' }, this.temp, this.tempFeels), this.insul);
    const vit = h('div', { class: 'vitals' });
    const defs: [string, string, string][] = [
      ['health', 'Health', 'health'],
      ['warmth', 'Body heat', 'bodyheat'],
      ['wetness', 'Wet', 'wetness'],
      ['energy', 'Energy', 'energy'],
      ['hydration', 'Water', 'hydration'],
    ];
    for (const [key, label, ic] of defs) {
      const fill = h('div', { class: 'fill' });
      const num = h('div', { class: 'num' });
      const row = h('div', { class: 'vital', html: icon(ic) });
      row.append(h('div', {}, label), h('div', { class: 'track' }, fill), num);
      vit.append(row);
      this.vitals[key] = { row, fill, num };
    }
    this.staminaFill = h('div');
    this.stamina = h('div', { class: 'stamina' }, this.staminaFill);
    this.notices = h('div', { class: 'notices' });
    this.captions = h('div', { class: 'captions', 'aria-live': 'polite' });
    this.compassStrip = h('div', { class: 'strip' });
    this.compassDeg = h('div', { class: 'deg' });
    this.compass = h('div', { class: 'compass-tape hidden' }, this.compassStrip, h('div', { class: 'center' }), this.compassDeg);
    this.buildCompassStrip();
    this.fps = h('div', { class: 'fps hidden' });
    this.frostWarn = h('div', { class: 'frost-warn hidden', html: icon('frost', 13) }, h('span', {}, 'Frostbite risk: exposed skin is going numb'));
    this.frostOverlay = h('div', { class: 'frost-overlay' });
    this.scope = h('div', { class: 'scope hidden', 'aria-hidden': 'true' }, h('div', { class: 'scope-ring' }), h('div', { class: 'scope-h' }), h('div', { class: 'scope-v' }));
    const slots = h('div', { class: 'slots' });
    for (let i = 0; i < HOTBAR_SLOTS; i++) {
      const slot = h('div', { class: 'hb-slot empty' });
      slots.append(slot);
      this.hotbarSlots.push(slot);
    }
    this.hotbarMore = h('span', { class: 'more' });
    this.hotbarWorn = h('span', { class: 'worn' });
    this.hotbar = h('div', { class: 'hotbar' }, h('div', { class: 'hotbar-label' }, 'Pack', this.hotbarMore, this.hotbarWorn), slots);
    this.guideEl = h('div', { class: 'guide hidden' });
    this.el = h('div', { class: 'hud hidden' }, this.frostOverlay, this.scope, this.crosshair, this.prompt, this.objective, clock, this.guideEl, vit, this.frostWarn, this.stamina, this.compass, this.notices, this.hotbar, this.fps);
    root.append(this.el, this.captions);
  }

  private buildCompassStrip() {
    // 3 revolutions so we can scroll seamlessly; 2.2 px per degree
    const px = 2.2;
    const labels: Record<number, string> = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };
    for (let d = -360; d <= 720; d += 5) {
      const n = ((d % 360) + 360) % 360;
      const x = (d + 360) * px;
      const tick = h('div', { class: 'tick', style: `left:${x}px;height:${n % 45 === 0 ? 10 : n % 15 === 0 ? 7 : 4}px` });
      this.compassStrip.append(tick);
      if (labels[n] !== undefined) {
        this.compassStrip.append(h('div', { class: `lbl ${n % 90 === 0 ? 'cardinal' : ''}`, style: `left:${x}px` }, labels[n]));
      } else if (n % 30 === 0) {
        this.compassStrip.append(h('div', { class: 'lbl', style: `left:${x}px;font-size:10px;color:var(--muted)` }, String(n)));
      }
    }
  }

  show(v: boolean) {
    this.el.classList.toggle('hidden', !v);
  }

  setPrompt(text: string | null, key = 'E') {
    if (!text) {
      this.prompt.classList.add('hidden');
      this.crosshair.classList.remove('active');
      return;
    }
    this.prompt.innerHTML = '';
    this.prompt.append(h('span', { class: 'key' }, key), h('span', {}, text));
    this.prompt.classList.remove('hidden');
    this.crosshair.classList.add('active');
  }

  /**
   * The current objective: a chapter label, one line saying what to do, an
   * optional checklist (or a list of options to choose between) and a hint.
   * Cheap to call every second: the DOM is only touched when something changed.
   */
  setObjective(chapter: string, text: string, hint = '', steps: ObjectiveStep[] = [], why = '') {
    const key = JSON.stringify([chapter, text, hint, steps, why]);
    if (key === this.objKey) return;
    this.objKey = key;
    const changed = this.objText.textContent !== text;
    this.objChapter.textContent = chapter;
    this.objText.textContent = text;
    this.objHint.textContent = hint;
    this.objWhy.textContent = why;
    // Ticked steps gather at the top, in their order, with what is still to do below them
    // (a step and the sub-steps indented under it move together).
    const blocks: ObjectiveStep[][] = [];
    for (const st of steps) {
      if (st.sub && blocks.length) blocks[blocks.length - 1].push(st);
      else blocks.push([st]);
    }
    const ordered = [...blocks.filter((b) => b[0].done), ...blocks.filter((b) => !b[0].done)].flat();
    this.objSteps.replaceChildren(
      ...ordered.map((st) =>
        h('li', { class: `${st.kind ?? 'check'}${st.done ? ' done' : ''}${st.sub ? ' sub' : ''}` }, h('span', { class: 'mark' }), h('span', { class: 'label' }, st.label, st.detail ? h('span', { class: 'detail' }, ` ${st.detail}`) : '')),
      ),
    );
    this.objSteps.classList.toggle('hidden', steps.length === 0);
    if (changed) {
      this.objective.classList.remove('flash');
      void this.objective.offsetWidth;
      this.objective.classList.add('flash');
    }
  }

  setClock(time: string, cond: string) {
    this.clockTime.textContent = time;
    this.clockCond.textContent = cond;
  }

  setVitals(v: VitalsView) {
    const set = (k: keyof VitalsView, value: number, invert = false) => {
      const e = this.vitals[k];
      if (!e) return;
      e.fill.style.width = `${Math.max(0, Math.min(100, value))}%`;
      e.num.textContent = String(Math.round(value));
      const bad = invert ? value : 100 - value;
      e.row.classList.toggle('crit', bad > 70);
      e.row.classList.toggle('warn', bad > 45 && bad <= 70);
      e.row.classList.toggle('calm', bad < 25);
    };
    set('health', v.health);
    set('warmth', v.warmth);
    set('wetness', v.wetness, true);
    set('energy', v.energy);
    set('hydration', v.hydration);
    this.frostWarn.classList.toggle('hidden', v.frost < 45);
    this.frostWarn.classList.toggle('crit', v.frost >= 80);
    this.staminaFill.style.width = `${v.stamina}%`;
    this.stamina.style.opacity = v.stamina > 98 ? '0' : '1';
  }

  /** Air (or room) temperature, wind chill outdoors (null indoors), effective insulation %. */
  setTemperature(tempC: number, windChillC: number | null, insulationPct: number) {
    const fmt = (c: number) => `${c < 0 ? '−' : ''}${Math.abs(c)} °C`;
    this.temp.textContent = fmt(tempC);
    this.tempFeels.textContent = windChillC === null ? 'indoors' : windChillC < tempC - 0.5 ? `wind chill ${fmt(windChillC)}` : '';
    this.tempFeels.classList.toggle('danger', windChillC !== null && windChillC <= -25);
    this.insul.textContent = `Insulation ${insulationPct}%`;
    this.insul.classList.toggle('low', insulationPct < 50);
  }

  /** Fills the hotbar (the pack's slots); `used` is how many slots are taken. Re-renders only on change. */
  setHotbar(items: HotbarItem[], used: number, kg = 0, worn: string[] = [], hand = '') {
    const key = items.map((i) => `${i.id}:${i.badge}:${i.active ? 1 : 0}${i.selected ? 1 : 0}`).join('|') + `#${used}#${kg.toFixed(1)}#${worn.join(',')}#${hand}`;
    if (key === this.hotbarKey) return;
    this.hotbarKey = key;
    this.hotbarSlots.forEach((slot, i) => {
      const it = items[i];
      slot.innerHTML = '';
      slot.className = it ? `hb-slot${it.active ? ' on' : ''}${it.selected ? ' sel' : ''}` : 'hb-slot empty';
      slot.title = it ? `${i + 1}: ${it.name}` : '';
      slot.append(h('span', { class: 'n' }, String(i + 1)));
      if (!it) return;
      slot.append(h('span', { class: 'ic', html: icon(it.id, 26) }));
      if (it.badge) slot.append(h('span', { class: 'c' }, it.badge));
    });
    // Slots and weight: orange when every slot is taken or the load slows you.
    this.hotbarMore.textContent = `${used}/${HOTBAR_SLOTS} · ${kg.toFixed(1)}/${MAX_CARRY} kg`;
    this.hotbarMore.classList.toggle('full', used >= HOTBAR_SLOTS || kg > CARRY_CAPACITY);
    this.hotbarWorn.textContent = [hand ? `In hand: ${hand}` : '', worn.length ? `Wearing: ${worn.join(', ')}` : ''].filter(Boolean).join(' · ');
  }

  /** Brief highlight on a slot when its key is pressed. */
  pulseSlot(i: number) {
    const slot = this.hotbarSlots[i];
    if (!slot) return;
    slot.classList.remove('pulse');
    void slot.offsetWidth;
    slot.classList.add('pulse');
  }

  /** CSS frost at the screen edges (used when post-processing is off). */
  /** Through the scope (k: 0..1 how far the eye is behind it). */
  setScope(k: number) {
    this.scope.classList.toggle('hidden', k <= 0.01);
    this.scope.style.opacity = String(Math.min(1, k));
    this.crosshair.style.visibility = k > 0.01 ? 'hidden' : '';
  }

  setFrostOverlay(k: number) {
    this.frostOverlay.style.opacity = k > 0.01 ? String(Math.min(1, k)) : '0';
  }

  setCompass(visible: boolean, heading: number) {
    this.compass.classList.toggle('hidden', !visible);
    if (!visible) return;
    const px = 2.2;
    this.compassStrip.style.transform = `translateX(${210 - (heading + 360) * px}px)`;
    const card = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(heading / 45) % 8];
    this.compassDeg.textContent = `${String(Math.round(heading) % 360).padStart(3, '0')}°  ${card}`;
  }

  /** Field guide: how to meet a need, shown the first time it matters. */
  guide(topic: string, title: string, lines: string[], ms = 16000) {
    this.guideEl.replaceChildren(h('div', { class: 'eyebrow' }, `Field guide · ${topic}`), h('div', { class: 'title' }, title), h('ul', {}, ...lines.map((l) => h('li', {}, l))));
    this.guideEl.classList.remove('hidden');
    window.clearTimeout(this.guideTimer);
    this.guideTimer = window.setTimeout(() => this.guideEl.classList.add('hidden'), ms);
  }

  notify(text: string, kind: 'info' | 'decision' | 'alert' = 'info', ms = 4200) {
    const n = h('div', { class: `notice ${kind}` }, text);
    this.notices.append(n);
    while (this.notices.children.length > 5) this.notices.firstElementChild?.remove();
    setTimeout(() => (n.style.opacity = '0'), ms);
    setTimeout(() => n.remove(), ms + 700);
  }

  caption(speaker: string, text: string, ms: number, kind: string) {
    if (!this.subtitles && kind !== 'system') return;
    const c = h('div', { class: `caption ${kind}` }, h('span', { class: 'who' }, speaker), text);
    this.captions.append(c);
    while (this.captions.children.length > 3) this.captions.firstElementChild?.remove();
    setTimeout(() => c.remove(), ms);
  }

  clearCaptions() {
    this.captions.innerHTML = '';
  }

  setFps(visible: boolean, text: string) {
    this.fps.classList.toggle('hidden', !visible);
    if (visible) this.fps.textContent = text;
  }
}
