/** Modal overlays: the printed map and generic choice dialogs (there is no backpack screen: everything is on the hotbar). */
import { h, clear, dismiss } from './dom';
import type { MapRenderer } from './MapRenderer';

export interface DialogOption {
  label: string;
  primary?: boolean;
  disabled?: boolean;
  action: () => void;
}

export class Modals {
  private host: HTMLDivElement;
  current: 'map' | 'dialog' | 'tower' | null = null;
  onClose: () => void = () => {};
  private wrap: HTMLDivElement | null = null;

  constructor(root: HTMLElement) {
    this.host = h('div', { class: 'interactive' });
    root.append(this.host);
  }

  get open() {
    return this.current !== null;
  }

  close() {
    if (!this.current) return;
    if (this.wrap) dismiss(this.wrap);
    this.wrap = null;
    this.current = null;
    this.onClose();
  }

  mount(kind: Modals['current'], el: HTMLElement) {
    // Re-rendering the modal that is already open (e.g. selecting a backpack
    // slot) swaps its contents without replaying the entrance animation.
    if (this.wrap && this.current === kind) {
      el.classList.add('settled');
      this.wrap.replaceChildren(el);
      return;
    }
    clear(this.host);
    this.current = kind;
    const wrap = h('div', { class: 'modal-wrap' }, el);
    this.wrap = wrap;
    wrap.addEventListener('mousedown', (e) => {
      if (e.target === wrap && kind !== 'tower' && kind !== 'dialog') this.close();
    });
    this.host.append(wrap);
  }

  /* ---------------------------------------------------------------- Pack */
  showMap(map: MapRenderer, heading: number | null) {
    const c = map.baseMap(1000);
    const view = document.createElement('canvas');
    view.width = view.height = 1000;
    view.getContext('2d')!.drawImage(c, 0, 0);
    const sheet = h('div', { class: 'map-sheet' }, view);
    const info = h('div', { style: 'display:flex;justify-content:space-between;margin-top:10px;font:11px var(--mono);color:var(--muted);letter-spacing:0.08em' }, h('span', {}, 'PRINTED MAP · DOES NOT SHOW YOUR POSITION'), h('span', {}, heading === null ? 'NO COMPASS' : `COMPASS ${String(Math.round(heading)).padStart(3, '0')}°`), h('span', {}, 'M / ESC TO CLOSE'));
    this.mount('map', h('div', {}, sheet, info));
  }

  /* -------------------------------------------------------------- Dialog */
  dialog(title: string, body: string[], facts: [string, string][], options: DialogOption[]) {
    const modal = h(
      'div',
      { class: 'modal dialog' },
      h('div', { class: 'head' }, h('h1', {}, title)),
      ...body.map((b) => h('p', {}, b)),
      facts.length ? h('div', { class: 'facts' }, ...facts.flatMap(([k, v]) => [h('span', {}, k), h('b', {}, v)])) : null,
      h('div', { class: 'actions' }, ...options.map((o) => h('button', { class: `btn-line ${o.primary ? 'primary' : ''}`, disabled: o.disabled, onclick: () => { this.close(); o.action(); } }, o.label))),
    );
    this.mount('dialog', modal);
  }
}
