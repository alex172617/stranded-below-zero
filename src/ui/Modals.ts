/** Modal overlays: the printed map and generic choice dialogs (there is no backpack screen: everything is on the hotbar). */
import { h, clear, dismiss } from './dom';
import { LANDMARKS } from '../world/Layout';
import { MapRenderer } from './MapRenderer';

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
  showMap(map: MapRenderer, heading: number | null, you: { x: number; z: number; yaw: number }, target: { x: number; z: number; label: string } | null) {
    const S = 1000;
    const c = map.baseMap(S);
    const view = document.createElement('canvas');
    view.width = view.height = S;
    const g = view.getContext('2d')!;
    g.drawImage(c, 0, 0);
    const halo = (text: string, x: number, y: number, color: string) => {
      g.lineWidth = 4;
      g.strokeStyle = 'rgba(239, 233, 215, 0.95)';
      g.strokeText(text, x, y);
      g.fillStyle = color;
      g.fillText(text, x, y);
    };
    // The objective: a soft orange disc under the print, and "Objective" (or its name, off a landmark) beside it.
    if (target) {
      const [tx, ty] = MapRenderer.toPx(target.x, target.z, S);
      g.save();
      g.globalCompositeOperation = 'multiply';
      const grad = g.createRadialGradient(tx, ty, 4, tx, ty, 30);
      grad.addColorStop(0, 'rgba(232, 128, 64, 0.75)');
      grad.addColorStop(0.7, 'rgba(232, 128, 64, 0.45)');
      grad.addColorStop(1, 'rgba(232, 128, 64, 0)');
      g.fillStyle = grad;
      g.beginPath();
      g.arc(tx, ty, 30, 0, Math.PI * 2);
      g.fill();
      g.restore();
      g.save();
      const onLandmark = LANDMARKS.some((l) => l.name === target.label && Math.hypot(l.x - target.x, l.z - target.z) < 6);
      const label = onLandmark ? 'Objective' : target.label;
      g.font = '600 14px "Helvetica Neue", Arial, sans-serif';
      g.textBaseline = 'middle';
      g.textAlign = 'center';
      const w = g.measureText(label).width;
      const above = ty - 36 > 40;
      const lx = Math.min(S - w / 2 - 20, Math.max(w / 2 + 20, tx));
      halo(label, lx, above ? ty - 36 : ty + 38, '#a84f1f');
      g.restore();
    }
    // You: a small arrow pointing the way you face.
    {
      const [px, py] = MapRenderer.toPx(you.x, you.z, S);
      const dx = -Math.sin(you.yaw);
      const dy = -Math.cos(you.yaw);
      g.save();
      g.translate(px, py);
      g.rotate(Math.atan2(dx, -dy));
      g.beginPath();
      g.moveTo(0, -14);
      g.lineTo(9, 10);
      g.lineTo(0, 5);
      g.lineTo(-9, 10);
      g.closePath();
      g.fillStyle = '#b3261e';
      g.strokeStyle = '#f6f1e3';
      g.lineWidth = 2.5;
      g.lineJoin = 'round';
      g.stroke();
      g.fill();
      g.restore();
    }
    const sheet = h('div', { class: 'map-sheet' }, view);
    const info = h(
      'div',
      { class: 'map-info' },
      h('span', {}, target ? 'Red arrow: you · Orange: objective' : 'Red arrow: you'),
      h('span', {}, heading === null ? 'No compass' : `Compass ${String(Math.round(heading)).padStart(3, '0')}°`),
      h('span', {}, 'M or Esc to close'),
    );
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
