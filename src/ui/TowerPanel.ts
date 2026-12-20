/**
 * Relay Tower 3 control panel puzzle (fictional equipment):
 *   1. Repair: the blown main fuse, the hut generator's cracked spark plug and
 *      its dry tank (any order; the first look is the inspection, at first light on day two)
 *   2. Start the hut generator and close the main breaker
 *   3. Tune the relay to the station emergency channel (noted in the cabin)
 *   4. Compose and transmit a distress message
 * State persists between visits so the player can leave and come back.
 */
import { h } from './dom';

export interface TowerState {
  fuse: boolean;
  /** A new spark plug is in the hut generator. */
  plug: boolean;
  generator: boolean;
  /** The hut generator's tank has been filled from a carried can. */
  fuelled: boolean;
  pulls: number;
  breaker: boolean;
  channel: number | null;
  locked: boolean;
  transmitted: boolean;
}

export const newTowerState = (): TowerState => ({ fuse: false, plug: false, generator: false, fuelled: false, pulls: 0, breaker: false, channel: null, locked: false, transmitted: false });

export interface TowerHooks {
  hasFuse: () => boolean;
  useFuse: () => void;
  hasFuel: () => boolean;
  useFuel: () => void;
  hasPlug: () => boolean;
  usePlug: () => void;
  readNotes: () => boolean;
  truth: () => { injured: boolean; cold: boolean };
  sound: (kind: 'click' | 'static' | 'pull' | 'engine' | 'radio', level?: number) => void;
  transmit: (msg: { location: string; injured: boolean; cold: boolean; need: string; conditionAccurate: boolean }) => void;
  close: () => void;
  powered: () => void;
}

const EMERGENCY_CHANNEL = 4;

export function buildTowerPanel(state: TowerState, hooks: TowerHooks): HTMLElement {
  const root = h('div', { class: 'modal tower' });
  let msgLocation: string | null = null;
  let msgInjured = false;
  let msgCold = false;
  let msgNeed: string | null = null;

  const render = () => {
    root.innerHTML = '';
    const repaired = state.fuse && state.plug && state.fuelled;
    const step = !repaired ? 0 : !state.breaker ? 1 : !state.locked ? 2 : 3;
    const steps = ['Repair', 'Power', 'Channel', 'Transmit'].map((n, i) => h('div', { class: `step ${i < step || state.transmitted ? 'done' : i === step ? 'cur' : ''}` }, `${i + 1}. ${n}`));
    root.append(
      h('div', { class: 'head' }, h('h1', {}, 'Relay Tower 3 · Control Panel'), h('button', { class: 'btn-line', onclick: () => hooks.close() }, 'Step away')),
      h('div', { class: 'steps' }, ...steps),
    );
    const con = h('div', { class: 'console' });
    root.append(con);
    const line = (t: string, dim = false) => con.append(h('div', { class: dim ? 'dim' : '' }, t));

    if (state.transmitted) {
      line('> TRANSMISSION SENT · RELAY ACK RECEIVED');
      line('> Dispatch will call back on this channel and the station radio.', true);
      return;
    }
    if (step === 0) {
      line('RELAY 3 · STATUS: NO POWER');
      const parts: [boolean, string, string, () => boolean, () => void, string, string][] = [
        [state.fuse, 'Main fuse F1 (30A): OK', 'Main fuse F1 (30A): BLOWN', hooks.hasFuse, hooks.useFuse, 'Install the 30A fuse', 'A spare 30A fuse: the shelf in the ranger cabin.'],
        [state.plug, 'Hut generator spark plug: NEW', 'Hut generator spark plug: CRACKED', hooks.hasPlug, hooks.usePlug, 'Fit the spark plug', 'A spark plug: the Equipment Shed keeps small-engine parts.'],
        [state.fuelled, 'Hut generator tank: FULL', 'Hut generator tank: DRY', hooks.hasFuel, hooks.useFuel, 'Pour in the fuel can', 'Fuel: the Abandoned Research Camp, up the Old Survey Path.'],
      ];
      for (const [ok, good, bad] of parts) line(ok ? good : bad, ok);
      const acts = h('div', { style: 'display:flex;flex-direction:column;gap:8px;align-items:flex-start' });
      parts.forEach(([ok, , , has, use, label, where], i) => {
        if (ok) return;
        if (has()) acts.append(h('button', { class: 'btn-line primary', onclick: () => {
          use();
          if (i === 0) state.fuse = true;
          else if (i === 1) state.plug = true;
          else state.fuelled = true;
          hooks.sound('click');
          render();
        } }, label));
        else acts.append(h('div', { style: 'color:var(--orange);font-size:14px' }, where));
      });
      root.append(acts);
      return;
    }
    if (step === 1) {
      line('F1 (30A): OK');
      line(state.generator ? 'GENERATOR: RUNNING · 230V' : 'GENERATOR: STOPPED · fuel 95%', !state.generator);
      line(state.breaker ? 'MAIN BREAKER: CLOSED' : 'MAIN BREAKER: OPEN', !state.breaker);
      const acts = h('div', { style: 'display:flex;gap:8px' });
      if (!state.generator)
        acts.append(h('button', { class: 'btn-line primary', onclick: () => {
          state.pulls++;
          hooks.sound('pull');
          if (state.pulls >= 3) {
            state.generator = true;
            hooks.sound('engine');
          }
          render();
        } }, state.pulls === 0 ? 'Pull starter cord' : `Pull again (${state.pulls})`));
      else acts.append(h('button', { class: 'btn-line primary', onclick: () => { state.breaker = true; hooks.sound('click'); hooks.powered(); render(); } }, 'Close main breaker'));
      root.append(acts);
      return;
    }
    if (step === 2) {
      line('POWER: OK · RELAY ONLINE');
      line(hooks.readNotes() ? 'Station notes: emergency relay is on CHANNEL 4.' : 'Select the station emergency channel. Listen for a carrier.', true);
      const meterFill = h('div', { style: `width:${state.channel === EMERGENCY_CHANNEL ? 92 : state.channel ? 8 + ((state.channel * 37) % 20) : 0}%` });
      const dial = h('div', { class: 'dial' });
      for (let c = 1; c <= 8; c++) {
        dial.append(h('button', { class: state.channel === c ? 'on' : '', onclick: () => {
          state.channel = c;
          hooks.sound(c === EMERGENCY_CHANNEL ? 'click' : 'static', c === EMERGENCY_CHANNEL ? 0.1 : 0.8);
          render();
        } }, String(c)));
      }
      root.append(h('div', { class: 'eyebrow' }, 'Channel'), dial, h('div', { class: 'meter' }, meterFill));
      if (state.channel === EMERGENCY_CHANNEL) {
        line('CH 4: CARRIER DETECTED · STATION RELAY NETWORK');
        root.append(h('button', { class: 'btn-line primary', onclick: () => { state.locked = true; hooks.sound('click', 0); render(); } }, 'Lock channel'));
      } else if (state.channel) line(`CH ${state.channel}: NO CARRIER · static`, true);
      return;
    }
    // Step 3: compose message
    line('CH 4 LOCKED · READY TO TRANSMIT');
    line('Compose your message. Dispatch will act on what you tell them.', true);
    const opt = (label: string, on: boolean, fn: () => void) => h('button', { class: `btn-line ${on ? 'primary' : ''}`, onclick: () => { fn(); hooks.sound('click', 0); render(); } }, label);
    root.append(
      h('div', { class: 'field' }, h('div', { class: 'eyebrow' }, 'Your location'), h('div', { class: 'opts' },
        opt('Relay Tower 3, east ridge', msgLocation === 'tower', () => (msgLocation = 'tower')),
        opt('Somewhere in the forest', msgLocation === 'vague', () => (msgLocation = 'vague')),
        opt('Ranger cabin', msgLocation === 'cabin', () => (msgLocation = 'cabin')))),
      h('div', { class: 'field' }, h('div', { class: 'eyebrow' }, 'Your condition (select all that apply)'), h('div', { class: 'opts' },
        opt('Injured', msgInjured, () => (msgInjured = !msgInjured)),
        opt('Cold and wet', msgCold, () => (msgCold = !msgCold)),
        opt('No injuries, warm', !msgInjured && !msgCold, () => { msgInjured = false; msgCold = false; }))),
      h('div', { class: 'field' }, h('div', { class: 'eyebrow' }, 'Request'), h('div', { class: 'opts' },
        opt('Request evacuation', msgNeed === 'evac', () => (msgNeed = 'evac')),
        opt('Request a weather update', msgNeed === 'weather', () => (msgNeed = 'weather')))),
      h('button', { class: 'btn-line primary', disabled: !msgLocation || !msgNeed, onclick: () => {
        const t = hooks.truth();
        state.transmitted = true;
        hooks.transmit({ location: msgLocation!, injured: msgInjured, cold: msgCold, need: msgNeed!, conditionAccurate: t.injured === msgInjured && t.cold === msgCold });
        render();
      } }, 'Hold to transmit'),
    );
  };
  render();
  return root;
}
