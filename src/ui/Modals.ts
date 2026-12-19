/** Modal overlays: the printed map and generic choice dialogs (there is no backpack screen: everything is on the hotbar). */
import { h, clear, dismiss } from './dom';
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
    // The objective: an orange ring with its name.
    if (target) {
      const [tx, ty] = MapRenderer.toPx(target.x, target.z, S);
      g.save();
      g.fillStyle = 'rgba(217, 115, 59, 0.18)';
      g.beginPath();
      g.arc(tx, ty, 34, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = '#d9733b';
      g.lineWidth = 4;
      g.setLineDash([10, 6]);
      g.beginPath();
      g.arc(tx, ty, 34, 0, Math.PI * 2);
      g.stroke();
      g.setLineDash([]);
      g.font = '700 19px "Helvetica Neue", Arial, sans-serif';
      const label = `OBJECTIVE · ${target.label}`;
      const w = g.measureText(label).width;
      const lx = Math.min(S - w - 16, Math.max(12, tx - w / 2));
      const ly = ty - 46 < 30 ? ty + 62 : ty - 46;
      g.fillStyle = 'rgba(230, 223, 202, 0.92)';
      g.fillRect(lx - 6, ly - 19, w + 12, 26);
      g.fillStyle = '#a84f1f';
      g.fillText(label, lx, ly);
      g.restore();
    }
    // You: an arrow pointing the way you face.
    {
      const [px, py] = MapRenderer.toPx(you.x, you.z, S);
      const dx = -Math.sin(you.yaw);
      const dy = -Math.cos(you.yaw);
      g.save();
      g.translate(px, py);
      g.rotate(Math.atan2(dx, -dy));
      g.fillStyle = 'rgba(178, 34, 34, 0.18)';
      g.beginPath();
      g.arc(0, 0, 24, 0, Math.PI * 2);
      g.fill();
      g.beginPath();
      g.moveTo(0, -20);
      g.lineTo(13, 14);
      g.lineTo(0, 7);
      g.lineTo(-13, 14);
      g.closePath();
      g.fillStyle = '#b22222';
      g.strokeStyle = '#fff8ea';
      g.lineWidth = 3;
      g.stroke();
      g.fill();
      g.restore();
      g.font = '700 17px "Helvetica Neue", Arial, sans-serif';
      g.fillStyle = '#7a1414';
      g.fillText('YOU', px + 22, py + 6);
    }
    const sheet = h('div', { class: 'map-sheet' }, view);
    const info = h('div', { style: 'display:flex;justify-content:space-between;margin-top:10px;font:11px var(--mono);color:var(--muted);letter-spacing:0.08em' }, h('span', {}, target ? 'ARROW = YOU · RING = OBJECTIVE' : 'ARROW = YOU'), h('span', {}, heading === null ? 'NO COMPASS' : `COMPASS ${String(Math.round(heading)).padStart(3, '0')}°`), h('span', {}, 'M / ESC TO CLOSE'));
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
