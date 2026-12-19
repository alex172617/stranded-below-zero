/** Full-screen UI: loading, main menu, pause, settings, how-to-play, credits, title cards. */
import { h, clear, dismiss } from './dom';
import { topoBackground } from './MapRenderer';
import { applyPreset, type Preset, type Settings } from '../core/Settings';
import { DISCLAIMER } from '../education/principles';
import { NAME_MAX, SOFT_LIMIT, HARD_LIMIT, nameProblem, cleanName, suggestName, oldestExpedition, defaultName, type Expedition } from '../core/Expeditions';
import { buildChecklist } from './Checklist';
import type { GoalStep, GoalView, Plan } from '../missions/Mission';

type PanelId = 'new' | 'replay' | 'howto' | 'checklist' | 'settings' | 'credits' | 'goal';

export class Screens {
  readonly loading: HTMLDivElement;
  private loadBar: HTMLDivElement;
  private loadStatus: HTMLDivElement;
  readonly menu: HTMLDivElement;
  private menuNav: HTMLElement;
  readonly pause: HTMLDivElement;
  private panelHost: HTMLDivElement;
  readonly fade: HTMLDivElement;
  readonly titleCard: HTMLDivElement;
  readonly skipHint: HTMLDivElement;
  private topo: string;
  /** Which side panel is showing; clicking its button again closes it. */
  private current: PanelId | null = null;

  /** Start a new expedition with this (already validated) name. */
  onNewExpedition: (name: string) => void = () => {};
  onReplay: (id: string) => void = () => {};
  /** Something is about to start (audio can be created during this click). */
  onWarmUp: () => void = () => {};
  onResume: () => void = () => {};
  onRestart: () => void = () => {};
  /** Saves here and quits; returns why it could not save, or null once it has. */
  onSaveQuit: () => string | null = () => null;
  onQuitUnsaved: () => void = () => {};
  /** The road home for the Objective page (null outside a run). */
  goalView: () => GoalView | null = () => null;
  /** Picks a way out from the Objective page. */
  onChoosePlan: (plan: Plan) => void = () => {};
  /** The expedition's current save ("Day 2, 09:10 · Morning"), if any. */
  lastSave: () => string | null = () => null;
  onSettingsChanged: (s: Settings, needsReload: boolean) => void = () => {};
  expeditions: () => Expedition[] = () => [];
  /** "Day 2, 09:10 · Morning" if the expedition has saved progress. */
  checkpointFor: (id: string) => string | null = () => null;
  onContinue: (id: string) => void = () => {};
  /** Returns why the name cannot be used, or null once renamed. */
  onRename: (id: string, name: string) => string | null = () => null;
  onDelete: (id: string) => void = () => {};

  constructor(private root: HTMLElement, private settings: Settings) {
    this.topo = topoBackground(7);
    this.loadBar = h('div');
    this.loadStatus = h('div', { class: 'status' }, 'Preparing');
    this.loading = h(
      'div',
      { class: 'loading' },
      h('div', { class: 'topo', style: `background-image:url(${this.topo})` }),
      h('div', { class: 'inner' }, h('div', { class: 'eyebrow' }, 'Winter Emergency Survival Simulator'), h('h1', { class: 'title-xl' }, 'STRANDED'), h('div', { class: 'title-bz' }, 'BELOW ZERO'), h('div', { class: 'bar' }, this.loadBar), this.loadStatus),
    );
    this.menuNav = h('nav');
    this.menu = h(
      'div',
      { class: 'menu hidden interactive' },
      h('div', { class: 'title-block' }, h('h1', { class: 'title-xl' }, 'STRANDED'), h('div', { class: 'title-bz' }, 'BELOW ZERO'), h('div', { class: 'title-sub' }, 'An Interactive Winter Emergency Survival Simulator')),
      this.menuNav,
      h('div', { class: 'foot' }, h('p', {}, DISCLAIMER), h('span', { class: 'tag' }, 'CARIBOU FORK RESEARCH STATION')),
    );
    this.pause = h('div', { class: 'pause-overlay hidden interactive' });
    this.panelHost = h('div', { class: 'interactive' });
    this.fade = h('div', { class: 'fade-overlay' });
    this.titleCard = h('div', { class: 'title-card' }, h('div', { class: 'inner' }, h('div', { class: 'eyebrow' }, 'Caribou Fork · Alaska Range foothills · December'), h('h1', { class: 'title-xl', style: 'margin-top:16px' }, 'STRANDED'), h('div', { class: 'title-bz' }, 'BELOW ZERO'), h('div', { class: 'rule' })));
    this.skipHint = h('div', { class: 'skip-hint hidden' }, 'Space · Skip');
    root.append(this.loading, this.menu, this.pause, this.panelHost, this.titleCard, this.skipHint, this.fade);
    this.buildMenu();
  }

  setLoading(f: number, label: string) {
    this.loadBar.style.width = `${Math.round(f * 100)}%`;
    this.loadStatus.textContent = label;
  }

  loadError(msg: string) {
    this.loading.querySelector('.inner')!.append(h('div', { class: 'error' }, msg));
    this.loadBar.parentElement!.classList.add('hidden');
    this.loadStatus.classList.add('hidden');
  }

  hideLoading() {
    this.loading.style.opacity = '0';
    setTimeout(() => this.loading.classList.add('hidden'), 800);
  }

  buildMenu() {
    clear(this.menuNav);
    const resumable = this.expeditions().find((e) => this.checkpointFor(e.id));
    const items = [
      resumable
        ? h('button', { class: 'btn continue', onclick: () => { this.closePanel(); this.onContinue(resumable.id); } }, `Continue: ${resumable.name}`, h('span', { class: 'sub' }, this.checkpointFor(resumable.id) ?? ''))
        : null,
      h('button', { class: 'btn', 'data-panel': 'new', onclick: () => this.showNewExpedition() }, 'New Expedition'),
      this.expeditions().length ? h('button', { class: 'btn', 'data-panel': 'replay', onclick: () => this.showReplay() }, 'Replay Expedition') : null,
      h('button', { class: 'btn', 'data-panel': 'howto', onclick: () => this.showHowTo() }, 'How to Play'),
      h('button', { class: 'btn', 'data-panel': 'checklist', onclick: () => this.showChecklist() }, 'Preparedness Checklist'),
      h('button', { class: 'btn', 'data-panel': 'settings', onclick: () => this.showSettings() }, 'Settings'),
      h('button', { class: 'btn', 'data-panel': 'credits', onclick: () => this.showCredits() }, 'Credits'),
    ];
    for (const i of items) if (i) this.menuNav.append(i);
    this.markActive();
  }

  showMenu(v: boolean) {
    if (v) this.buildMenu();
    this.menu.classList.toggle('hidden', !v);
    if (!v) this.closePanel();
  }

  showPause(v: boolean, blocked?: string) {
    clear(this.pause);
    if (v && blocked) {
      // Save and Quit could not save at this moment: say why, and offer the choices.
      const last = this.lastSave();
      this.pause.append(
        h('div', { class: 'eyebrow', style: 'margin-bottom:18px' }, 'Cannot save right now'),
        h('p', { class: 'note', style: 'width:300px;margin:0 0 14px' }, `${blocked} ${last ? `If you quit now, Continue picks up from your last save: ${last}.` : 'There is no save yet for this expedition, so quitting now loses this run.'}`),
        h(
          'nav',
          { style: 'display:flex;flex-direction:column;gap:2px;width:300px' },
          h('button', { class: 'btn', onclick: () => this.onResume() }, 'Keep playing'),
          h('button', { class: 'btn', onclick: () => this.onQuitUnsaved() }, last ? 'Quit to last save' : 'Quit without saving'),
        ),
      );
    } else if (v) {
      this.pause.append(
        h('div', { class: 'eyebrow', style: 'margin-bottom:18px' }, 'Paused'),
        h(
          'nav',
          { style: 'display:flex;flex-direction:column;gap:2px;width:300px' },
          h('button', { class: 'btn', onclick: () => this.onResume() }, 'Resume'),
          h('button', { class: 'btn', 'data-panel': 'goal', onclick: () => this.showGoal() }, 'Objective'),
          h('button', { class: 'btn', 'data-panel': 'howto', onclick: () => this.showHowTo() }, 'How to Play'),
          h('button', { class: 'btn', 'data-panel': 'settings', onclick: () => this.showSettings() }, 'Settings'),
          h('button', { class: 'btn', onclick: () => this.onRestart() }, 'Restart Expedition'),
          h('button', {
            class: 'btn',
            onclick: () => {
              const blocked = this.onSaveQuit();
              if (blocked) this.showPause(true, blocked);
            },
          }, 'Save and Quit'),
        ),
      );
    }
    this.pause.classList.toggle('hidden', !v);
    if (!v) this.closePanel();
    else this.markActive();
  }

  closePanel() {
    this.current = null;
    this.markActive();
    for (const el of Array.from(this.panelHost.children)) if (!el.classList.contains('leaving')) dismiss(el as HTMLElement);
  }

  get panelOpen() {
    return this.current !== null;
  }

  /** Highlight the menu/pause button whose panel is open. */
  private markActive() {
    for (const b of Array.from(this.root.querySelectorAll<HTMLElement>('[data-panel]'))) {
      const on = b.dataset.panel === this.current;
      b.classList.toggle('active', on);
      b.setAttribute('aria-expanded', String(on));
    }
  }

  /** Open panel `id`, or close it if it is already the one showing. */
  private toggle(id: PanelId, build: () => void) {
    if (this.current === id) this.closePanel();
    else build();
  }

  private panel(id: PanelId, title: string, ...body: (Node | null)[]) {
    // Switching from one open panel to another (or re-rendering the same one)
    // swaps the contents in place instead of sliding a new sheet in.
    const swap = this.current !== null;
    clear(this.panelHost);
    this.current = id;
    const p = h('div', { class: `panel${swap ? ' swap' : ''}`, role: 'dialog', 'aria-label': title }, h('div', { class: 'head' }, h('h1', {}, title), h('button', { class: 'btn-line', onclick: () => this.closePanel() }, 'Close')), ...body);
    this.panelHost.append(p);
    this.markActive();
    return p;
  }

  showNewExpedition() {
    // Opening this panel is a click: warm up audio now so Begin starts the flight at once.
    this.onWarmUp();
    this.toggle('new', () => this.renderNewExpedition());
  }

  private renderNewExpedition() {
    const input = h('input', { class: 'name-input', maxlength: NAME_MAX, placeholder: 'For example: First Winter', 'aria-label': 'Expedition name', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
    const problem = h('p', { class: 'form-error', role: 'alert' });
    const begin = h('button', { class: 'btn-line primary', disabled: true }, 'Begin') as HTMLButtonElement;
    const count = this.expeditions().length;
    const full = count >= HARD_LIMIT;
    const oldest = count >= SOFT_LIMIT ? oldestExpedition() : null;
    const suggest = h('button', { class: 'btn-line', type: 'button', onclick: () => { input.value = suggestName(); check(true); input.focus(); } }, 'Suggest a name');
    const check = (show: boolean) => {
      const why = full ? `You have ${HARD_LIMIT} expeditions, the most this browser keeps. Delete one from Replay Expedition first.` : nameProblem(input.value);
      begin.disabled = why !== null;
      problem.textContent = show && why && cleanName(input.value) ? why : '';
      return why === null;
    };
    const go = () => {
      if (!check(true)) return;
      const name = cleanName(input.value);
      this.closePanel();
      this.onNewExpedition(name);
    };
    input.addEventListener('input', () => check(true));
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') go();
    });
    begin.addEventListener('click', go);
    this.panel(
      'new',
      'New Expedition',
      h('p', {}, 'December in the Alaska backcountry. You are a field technician dropped at Caribou Fork Research Station, far from any road, for three days of work. The helicopter will be back for you at the end of them. The weather has other plans.'),
      h('div', { class: 'row name-row' }, h('label', { for: 'exp-name' }, 'Name this expedition'), h('div', { class: 'name-field' }, input, suggest)),
      h('p', { class: 'note warn' }, 'Use a made-up name, not your own: names stay in this browser, but anyone using it can see them.'),
      problem,
      full ? h('p', { class: 'form-error' }, `You have ${HARD_LIMIT} expeditions, the most this browser keeps. Delete one from Replay Expedition to start another.`)
        : oldest ? h('p', { class: 'note' }, `You have ${count} expeditions. Consider deleting old ones in Replay Expedition (the one played longest ago is "${oldest.name}").`) : null,
      h('p', { class: 'note' }, 'Each expedition gets its own landscape: the shape of the hills, where the forest grows, where animals and dead wood turn up, and small shifts in when the weather turns. The station, the trails, the supplies and the story are the same every time. Replay an expedition to try the same ground again and compare your decisions. Progress is saved automatically each morning and when a chapter begins, and Save and Quit in the pause menu saves exactly where you are, so you can stop and continue later. Names and saves stay only in this browser.'),
      h('div', { style: 'display:flex;gap:10px;margin-top:22px' }, begin),
    );
    input.id = 'exp-name';
    // Ready to go: "Expedition 1" (or the next free number), selected so typing replaces it.
    input.value = defaultName();
    check(false);
    input.addEventListener('focus', () => input.select());
    setTimeout(() => {
      input.focus();
      input.select();
    }, 60);
  }

  showReplay() {
    this.toggle('replay', () => this.renderReplay());
  }

  /** Redraws the replay list in place (after a rename or delete), and the menu buttons. */
  private renderReplayAgain() {
    this.buildMenu();
    this.closePanel();
    if (this.expeditions().length) this.showReplay();
  }

  private renderReplay() {
    const list = this.expeditions();
    const OUT: Record<string, string> = { rescued: 'Rescued', sheltered: 'Sheltered', 'self-rescue': 'Self-rescue', failed: 'Lost', abandoned: 'Abandoned' };
    const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    const rows = list.map((e) => {
      const last = e.lastOutcome ? `Last: ${OUT[e.lastOutcome] ?? e.lastOutcome}${e.lastScore !== null && e.lastScore !== undefined ? ` · ${e.lastScore}` : ''}` : 'Not finished yet';
      const best = e.best !== null && e.best !== undefined ? ` · Best ${e.best}` : '';
      const saved = this.checkpointFor(e.id);
      const row = h('li', { class: 'exp-row' });
      const info = h('div', { class: 'exp-info' }, h('div', { class: 'exp-name' }, e.name), h('div', { class: 'exp-meta' }, `Started ${day(e.created)} · ${e.attempts} ${e.attempts === 1 ? 'attempt' : 'attempts'} · ${last}${best}`), saved ? h('div', { class: 'exp-meta saved' }, `Saved: ${saved}`) : null);
      const actions = h('div', { class: 'exp-actions' });
      const normal = () => {
        clear(actions);
        if (saved) actions.append(h('button', { class: 'btn-line primary', onclick: () => { this.closePanel(); this.onContinue(e.id); } }, 'Continue'));
        actions.append(
          h('button', { class: 'btn-line', onclick: () => (saved ? confirm('Start over? The saved progress is discarded.', 'Start over', () => { this.closePanel(); this.onReplay(e.id); }) : (this.closePanel(), this.onReplay(e.id))) }, saved ? 'Start over' : 'Replay'),
          h('button', { class: 'btn-line', onclick: rename }, 'Rename'),
          h('button', { class: 'btn-line', onclick: () => confirm(`Delete "${e.name}"${saved ? ' and its saved progress' : ''}? This cannot be undone.`, 'Delete', () => { this.onDelete(e.id); this.renderReplayAgain(); }) }, 'Delete'),
        );
      };
      const confirm = (question: string, yes: string, fn: () => void) => {
        clear(actions);
        actions.append(h('span', { class: 'exp-ask' }, question), h('button', { class: 'btn-line primary', onclick: fn }, yes), h('button', { class: 'btn-line', onclick: normal }, 'Cancel'));
      };
      const rename = () => {
        clear(actions);
        const field = h('input', { class: 'name-input', maxlength: NAME_MAX, value: e.name, 'aria-label': 'New name', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
        const err = h('p', { class: 'form-error', role: 'alert' });
        const save = () => {
          const why = this.onRename(e.id, field.value);
          if (why) err.textContent = why;
          else this.renderReplayAgain();
        };
        field.addEventListener('keydown', (ev) => {
          ev.stopPropagation();
          if (ev.key === 'Enter') save();
          if (ev.key === 'Escape') normal();
        });
        actions.append(h('div', { class: 'exp-rename' }, field, err), h('button', { class: 'btn-line primary', onclick: save }, 'Save'), h('button', { class: 'btn-line', onclick: normal }, 'Cancel'));
        setTimeout(() => field.select(), 30);
      };
      normal();
      row.append(info, actions);
      return row;
    });
    this.panel(
      'replay',
      'Replay Expedition',
      h('p', {}, 'Same landscape and weather timing as before. Continue picks up from the last save (each morning, and when a chapter begins); starting over begins a new attempt, and your new assessment is compared with your last attempt on that expedition.'),
      list.length ? h('ul', { class: 'exp-list' }, ...rows) : h('p', {}, 'No expeditions yet.'),
    );
  }

  showHowTo() {
    this.toggle('howto', () => this.renderHowTo());
  }

  showGoal() {
    this.toggle('goal', () => this.renderGoal());
  }

  private renderGoal() {
    const v = this.goalView();
    if (!v) return;
    const MARK = { done: '✓', now: '→', todo: '·' } as const;
    const list = (steps: GoalStep[]) =>
      h('ol', { class: 'goal-steps' }, ...steps.map((st) => h('li', { class: st.state }, h('span', { class: 'm' }, MARK[st.state]), h('span', {}, h('span', { class: 'l' }, st.label), st.detail && st.state !== 'done' ? h('span', { class: 'd' }, st.detail) : ''))));
    this.panel(
      'goal',
      'Objective',
      h('p', { class: 'goal-lead' }, v.lead),
      h('h2', { class: 'section' }, 'Get through the storm'),
      list(v.steps),
      h('h2', { class: 'section' }, 'Then choose your way out'),
      ...v.ways.map((w) =>
        h(
          'div',
          { class: `goal-way${w.chosen ? ' chosen' : ''}` },
          h('h3', {}, w.name, w.chosen ? h('span', { class: 'tag' }, 'Your plan') : ''),
          h('p', {}, w.text),
          list(w.steps),
          w.note ? h('p', { class: 'note' }, w.note) : '',
          v.canChoose && !w.chosen ? h('button', { class: 'btn-line', onclick: () => { this.onChoosePlan(w.plan); this.renderGoal(); } }, 'Choose this way') : '',
        ),
      ),
      h('p', { class: 'note', style: 'margin-top:16px' }, v.after),
    );
  }

  private renderHowTo() {
    const k = (key: string, what: string) => [h('span', { class: 'key' }, key), h('span', {}, what)];
    this.panel(
      'howto',
      'How to Play',
      h('h2', { class: 'section' }, 'Controls'),
      h('div', { class: 'keys' }, ...k('W A S D', 'Move'), ...k('Mouse', 'Look'), ...k('Shift', 'Sprint (uses stamina)'), ...k('Space', 'Jump'), ...k('C', 'Crouch (keep still: play dead)'), ...k('E', 'Interact'), ...k('F', 'Flashlight'), ...k('1 – 9', 'Pack slots: select, press again to use (everything you carry is here)'), ...k('Q', 'Drop the selected item (Shift: the stack)'), ...k('M', 'Map (once found)'), ...k('G', 'Raise compass'), ...k('Esc', 'Pause')),
      h('p', { style: 'font-size:12px;color:var(--muted)' }, 'On the snowmachine: W throttle, S brake, A and D steer, E to get off.'),
      h('p', { style: 'font-size:12px;color:var(--muted)' }, 'The rifle (once found): press its slot number to carry it ready, R to load, hold right mouse to aim through the scope, left mouse to fire. Hold Shift while aiming to hold your breath and steady it.'),
      h('h2', { class: 'section' }, 'Your situation'),
      h('p', {}, 'Survive, get word out, and get out safely. A blizzard arrives early, your pickup is cancelled and the station goes dark. Get through the storm and the night, then choose your way out:'),
      h('ul', { class: 'howto-list' },
        h('li', {}, h('b', {}, 'Rescued.'), ' Repair Relay Tower 3 on the east ridge, transmit a distress call and signal the helicopter at Ridge Meadow.'),
        h('li', {}, h('b', {}, 'Sheltered.'), ' Restart the station generator, hear Dispatch on the radio, then survive at the cabin until the welfare flight on day 4: two more nights, each needing firewood, food and water.'),
        h('li', {}, h('b', {}, 'Self-Rescue.'), ' Repair the old snowmachine at the survey camp and ride out the Winter Trail, in daylight and out of the storm.'),
      ),
      h('p', {}, 'There are no markers in the world. Use trail signs, landmarks and your compass; once you find the map (M), it shows where you are, which way you face, and circles where your objective sends you. Whiteout snow hides the trail; deep snow off it is slow and tiring.'),
      h('h2', { class: 'section' }, 'Staying alive'),
      h('ul', { class: 'howto-list' },
        h('li', {}, h('b', {}, 'Body heat'), ' falls faster the lower the wind chill (shown next to the clock) and the less insulation you wear. Clothing, shelter, a lit stove, hand warmers and the blanket all help.'),
        h('li', {}, h('b', {}, 'Wet clothing'), ' loses most of its insulation. Snow, wading and sweat make you wet. Dry off by the stove or change into dry layers.'),
        h('li', {}, h('b', {}, 'Frostbite risk'), ' rises in severe wind chill, faster without a hat, and fastest with bare hands (mittens protect better than gloves). Get out of the wind.'),
        h('li', {}, h('b', {}, 'Energy and hydration'), ' drain in the cold, and a hungry body makes less heat. There are only a couple of ration bars at the station: snare hares, or hunt with the station rifle, then cook the meat through. Never eat game raw.'),
        h('li', {}, h('b', {}, 'Your pack'), ' has nine slots and you can carry 25 kg in all, clothes included. Identical items stack, up to a limit (two armloads of firewood, one fuel can, twenty cartridges a slot); clothing you wear takes no slot. Over 14 kg you slow down, more the heavier you are. When the pack is full or too heavy, drop something with Q.'),
        h('li', {}, h('b', {}, 'Wildlife'), ' can hurt you. Give moose room; if one charges, run and get a tree between you. A grizzly has been woken from its den: never run from it. Face it, talk calmly and back away slowly. If it attacks, play dead.'),
        h('li', {}, h('b', {}, 'The stove'), ' burns about four hours per armload of firewood. The night is long: stock up before you sleep.'),
        h('li', {}, h('b', {}, 'Carbon monoxide'), ' builds up if you burn fuel without a chimney indoors.'),
      ),
      h('h2', { class: 'section' }, 'Decisions and assessment'),
      h('p', {}, 'The game records meaningful choices along with the conditions you made them in. At the end you get a survival assessment with a preparedness score out of 100, a decision timeline, what to do differently, and a winter preparedness checklist. Real-world guidance is always cited and kept separate from game mechanics.'),
      h('p', { style: 'font-size:12px;color:var(--muted)' }, DISCLAIMER),
    );
  }

  showChecklist() {
    this.toggle('checklist', () => this.panel('checklist', 'Winter Preparedness Checklist', buildChecklist(), h('p', { style: 'font-size:12px;color:var(--muted);margin-top:18px' }, DISCLAIMER)));
  }

  showCredits() {
    this.toggle('credits', () => this.renderCredits());
  }

  private renderCredits() {
    this.panel(
      'credits',
      'Credits',
      h('p', {}, 'A winter edition of STRANDED, built for Hackstead: Winterfest as an individual student project. AI assistance was used during development; see AI-DISCLOSURE.md and ORIGINS.md.'),
      h('h2', { class: 'section' }, 'Assets'),
      h('p', {}, 'Photographed textures and scanned models from Poly Haven (polyhaven.com), CC0 1.0: forest ground, mud, rock, gravel, bark, planks, metal, rubber and fabric textures; rocks, stumps, dead trunk, branches, crate, table, stove, radio, flashlight and generator models. Simplified for real-time use. Full list in ASSETS.md.'),
      h('p', {}, 'Snow cover, snowfall, breath, frost, the boreal trees (spruce, birch and willow) and their bark and twig textures, terrain, the distant forest and mountain ranges, river ice, sky, aurora, weather, signage, winter clothing models and all audio are procedurally generated in code. The helicopter is generated by a Python script in Blender, textured with the Poly Haven materials above. The moose, caribou and snowshoe hare are generated by a Python script in Blender, with procedural coats.'),
      h('h2', { class: 'section' }, 'Libraries'),
      h('p', {}, 'three.js (MIT), Vite (MIT), TypeScript (Apache-2.0), Vitest (MIT), meshoptimizer / gltfpack (MIT).'),
      h('h2', { class: 'section' }, 'Safety sources'),
      h('p', {}, 'FEMA / Ready.gov, the National Weather Service, the Centers for Disease Control and Prevention, the American Red Cross, the U.S. National Park Service and the USDA Forest Service. Each principle and checklist line links its source page. See SOURCES.md.'),
      h('p', { style: 'font-size:12px;color:var(--muted)' }, DISCLAIMER),
    );
  }

  showSettings() {
    this.toggle('settings', () => this.renderSettings());
  }

  private renderSettings() {
    const s = this.settings;
    let needsReload = false;
    const emit = () => this.onSettingsChanged(s, needsReload);
    const range = (label: string, min: number, max: number, step: number, get: () => number, set: (v: number) => void, fmt = (v: number) => v.toFixed(2), reload = false) => {
      const val = h('span', { class: 'val' }, fmt(get()));
      const inp = h('input', { type: 'range', min, max, step, value: get() }) as HTMLInputElement;
      inp.addEventListener('input', () => {
        set(Number(inp.value));
        val.textContent = fmt(Number(inp.value));
        if (reload) needsReload = true;
        emit();
      });
      return h('div', { class: 'row' }, h('label', {}, label, ' ', val), inp);
    };
    const check = (label: string, get: () => boolean, set: (v: boolean) => void) => {
      const inp = h('input', { type: 'checkbox' }) as HTMLInputElement;
      inp.checked = get();
      inp.addEventListener('change', () => {
        set(inp.checked);
        emit();
      });
      return h('div', { class: 'row' }, h('label', {}, label), inp);
    };
    const presetSel = h('select', {}, ...(['low', 'medium', 'high', 'ultra'] as Preset[]).map((p) => h('option', { value: p, selected: s.graphics.preset === p }, p[0].toUpperCase() + p.slice(1)))) as HTMLSelectElement;
    presetSel.addEventListener('change', () => {
      applyPreset(s, presetSel.value as Preset);
      needsReload = true;
      emit();
      this.renderSettings();
    });
    const shadowSel = h('select', {}, ...['Off', 'Low', 'High', 'Ultra'].map((n, i) => h('option', { value: i, selected: s.graphics.shadowQuality === i }, n))) as HTMLSelectElement;
    shadowSel.addEventListener('change', () => {
      s.graphics.shadowQuality = Number(shadowSel.value) as 0 | 1 | 2 | 3;
      emit();
    });
    this.panel(
      'settings',
      'Settings',
      h('h2', { class: 'section' }, 'Graphics'),
      h('div', { class: 'row' }, h('label', {}, 'Preset'), presetSel),
      range('Resolution scale', 0.5, 1, 0.05, () => s.graphics.resolutionScale, (v) => (s.graphics.resolutionScale = v), (v) => `${Math.round(v * 100)}%`),
      h('div', { class: 'row' }, h('label', {}, 'Shadows'), shadowSel),
      range('Render distance', 150, 450, 10, () => s.graphics.renderDistance, (v) => (s.graphics.renderDistance = v), (v) => `${v} m`),
      range('Vegetation density (next expedition)', 0.4, 1.2, 0.05, () => s.graphics.vegetationDensity, (v) => (s.graphics.vegetationDensity = v), (v) => `${Math.round(v * 100)}%`, true),
      check('Post-processing', () => s.graphics.postProcessing, (v) => (s.graphics.postProcessing = v)),
      check('Anti-aliasing (MSAA)', () => s.graphics.antialias, (v) => (s.graphics.antialias = v)),
      check('Show FPS counter', () => s.showFps, (v) => (s.showFps = v)),
      h('h2', { class: 'section', style: 'margin-top:26px' }, 'Controls & comfort'),
      range('Mouse sensitivity', 0.2, 3, 0.05, () => s.mouseSensitivity, (v) => (s.mouseSensitivity = v)),
      check('Invert Y axis', () => s.invertY, (v) => (s.invertY = v)),
      range('Field of view', 60, 95, 1, () => s.fov, (v) => (s.fov = v), (v) => `${v}°`),
      range('Hands field of view', 45, 75, 1, () => s.viewmodelFov, (v) => (s.viewmodelFov = v), (v) => `${v}°`),
      range('Head movement', 0, 1, 0.05, () => s.headBob, (v) => (s.headBob = v), (v) => `${Math.round(v * 100)}%`),
      check('Reduced camera motion', () => s.reducedMotion, (v) => (s.reducedMotion = v)),
      check('Subtitles & captions', () => s.subtitles, (v) => (s.subtitles = v)),
      h('h2', { class: 'section', style: 'margin-top:26px' }, 'Audio'),
      range('Master', 0, 1, 0.05, () => s.volumeMaster, (v) => (s.volumeMaster = v), (v) => `${Math.round(v * 100)}%`),
      range('Ambience', 0, 1, 0.05, () => s.volumeAmbience, (v) => (s.volumeAmbience = v), (v) => `${Math.round(v * 100)}%`),
      range('Effects', 0, 1, 0.05, () => s.volumeEffects, (v) => (s.volumeEffects = v), (v) => `${Math.round(v * 100)}%`),
      range('Music', 0, 1, 0.05, () => s.volumeMusic, (v) => (s.volumeMusic = v), (v) => `${Math.round(v * 100)}%`),
      h('p', { style: 'font-size:12px;margin-top:18px' }, 'Settings are saved in this browser only.'),
    );
  }

  setFade(v: number, seconds = 1.2) {
    this.fade.style.transition = `opacity ${seconds}s ease`;
    this.fade.style.opacity = String(v);
  }

  showTitle(v: boolean) {
    this.titleCard.classList.toggle('show', v);
  }

  setLetterbox(v: boolean) {
    this.root.classList.toggle('letterbox', v);
  }
}
