/** Tiny DOM helpers (no framework). */

type Attrs = Record<string, string | number | boolean | ((e: any) => void) | undefined>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: (Node | string | null | undefined | false)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (k === 'html') el.innerHTML = String(v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return el;
}

export function clear(el: HTMLElement) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Minimal geometric line icons (no emoji). */
export const ICONS: Record<string, string> = {
  health: '<path d="M7 2.5v9M2.5 7h9"/>',
  warmth: '<path d="M7 1.5v7.5"/><circle cx="7" cy="10.5" r="2"/><path d="M9 4h2M9 6.5h2"/>',
  wetness: '<path d="M7 1.5C5 5 3.5 7 3.5 9a3.5 3.5 0 0 0 7 0C10.5 7 9 5 7 1.5z"/>',
  energy: '<path d="M8 1.5 3.5 8H7l-1 4.5L10.5 6H7z"/>',
  hydration: '<path d="M4.5 1.5h5M5 1.5v2l-1 1.5v7h6v-7L9 3.5v-2"/>',
  flashlight: '<path d="M3 4h6v6H3zM9 5l3-2v8l-3-2"/>',
  battery: '<path d="M2 4h9v6H2zM11 6h1.5v2H11M4 6v2M6 6v2"/>',
  compass: '<circle cx="7" cy="7" r="5.5"/><path d="M7 3.5 8.2 7 7 10.5 5.8 7z"/>',
  map: '<path d="M1.5 3 5 1.5l4 1.5 3.5-1.5v9.5L9 12.5 5 11l-3.5 1.5zM5 1.5V11M9 3v9.5"/>',
  water: '<path d="M5 1.5h4v2l1 1v8H4v-8l1-1z"/>',
  food: '<path d="M2 5h10v4H2zM4 5V9M6 5v4M8 5v4"/>',
  firstaid: '<path d="M1.5 3.5h11v8h-11zM7 5.5v4M5 7.5h4"/>',
  blanket: '<path d="M2 3h10v8H2zM2 3l10 8M12 3 2 11"/>',
  tablets: '<circle cx="5" cy="7" r="2.5"/><circle cx="9.5" cy="7" r="2.5"/>',
  rope: '<ellipse cx="7" cy="7" rx="5" ry="3"/><ellipse cx="7" cy="7" rx="3" ry="1.6"/>',
  fuse: '<path d="M2 5h10v4H2zM4 5v4M10 5v4M4 7h6"/>',
  flare: '<path d="M4 12 9.5 3M8 2.5l3 1.5M9.5 3l1 2.5"/>',
  parka: '<path d="M5 1.5h4l3.5 3-1.5 2-1-1v7h-6v-7l-1 1-1.5-2z"/><path d="M7 1.5v11"/>',
  hat: '<path d="M2.5 10a4.5 4.5 0 0 1 9 0zM2 10h10v2H2z"/><circle cx="7" cy="4" r="1"/>',
  mittens: '<path d="M4.5 12.5v-4l-1.5-2.5 1-1 1.5 1.5V3a2 2 0 0 1 4 0v5.5l-1 4z"/><path d="M4.5 11h4"/>',
  gloves: '<path d="M4.5 12.5V9L2.8 6.6l1-.9 1.2 1.3V3.2a.9.9 0 0 1 1.8 0V6V2.4a.9.9 0 0 1 1.8 0V6V3a.9.9 0 0 1 1.8 0v3.2V4.4a.8.8 0 0 1 1.6 0v4.6l-1.5 3.5z"/><path d="M4.5 11h5.6"/>',
  'dry-layers': '<path d="M4 2h6l2.5 2.5-1.5 1.5L10 5v7.5H4V5L3 6 1.5 4.5z"/><path d="M5.5 8h3"/>',
  handwarmer: '<path d="M3 3h8v8H3z"/><path d="M5 5.5c1 1 1-1 2 0s1-1 2 0M5 8.5c1 1 1-1 2 0s1-1 2 0"/>',
  firewood: '<circle cx="4" cy="9" r="2"/><circle cx="9" cy="9" r="2"/><circle cx="6.5" cy="5" r="2"/>',
  campstove: '<path d="M3 8h8v3H3zM4 11v1.5M10 11v1.5M4.5 8V6h5v2"/><path d="M6 3.5c.5-1 1.5-1 2 0"/>',
  axe: '<path d="M4 12.5 9.5 3"/><path d="M8.3 2.2c2 0 3.6 1.2 4.2 3l-3 .6-1.9-1.4z"/>',
  firekit: '<path d="M2.5 6h9v5.5h-9z"/><path d="M5 6V3.5M7 6V2.5M9 6V3.5"/>',
  kindling: '<path d="M2 11 12 5M2 8.5l9-4M3.5 12.5 12 8"/>',
  greenpoles: '<path d="M2 4.5h10M2 7h10M2 9.5h10"/><path d="M3 3.5v2M11 8.5v2"/>',
  fuel: '<path d="M3 4.5h7.5l1 1.5v6.5H3z"/><path d="M5 4.5V2.5h3.5M10.5 4.5 12 2.5"/><path d="M4.5 7.5l5 3.5M9.5 7.5l-5 3.5"/>',
  sparkplug: '<path d="M6 1.5h2v2.5H6zM5 4h4v2H5zM5.5 6h3v4h-3z"/><path d="M7 10v2.5M7 12.5h1.5"/>',
  snare: '<path d="M2 12.5 6 8.5"/><ellipse cx="8.5" cy="5.5" rx="3.2" ry="2.6"/>',
  hare: '<path d="M3 11.5c0-3 2-4.5 4.5-4.5S11.5 8.5 11.5 11.5z"/><path d="M8.5 7 7.5 2.5M9.8 7.3l.8-4.5"/>',
  'cooked-hare': '<path d="M2 9h10a5 3 0 0 1-10 0z"/><path d="M5 6.5c0-1 1-1 1-2M8 6.5c0-1 1-1 1-2"/>',
  rifle: '<path d="M1 9.5h4.5l1-1.5h6.5V7H6.5L5 8 1.5 7.5z"/><path d="M7 8.5v1.5M8 5.5h3"/>',
  ammo: '<path d="M3 12V6l1-3.5L5 6v6zM6.5 12V6l1-3.5L8.5 6v6zM10 12V6l1-3.5L12 6v6z"/>',
  meat: '<path d="M3 9c-1-3 1.5-6 5-6s4.5 3 3.5 5-3 3.5-5.5 3.5S3.5 10.5 3 9z"/><circle cx="8" cy="7" r="1.2"/>',
  'cooked-meat': '<path d="M3 9c-1-3 1.5-6 5-6s4.5 3 3.5 5-3 3.5-5.5 3.5S3.5 10.5 3 9z"/><path d="M5.5 6.5l3 3M7.5 5.5l2 2"/>',
  bodyheat: '<path d="M7 1.5v7.5"/><circle cx="7" cy="10.5" r="2"/><path d="M9 4h2M9 6.5h2"/>',
  insulation: '<path d="M2 4h10M2 7h10M2 10h10"/>',
  frost: '<path d="M7 1.5v11M2.2 4.2l9.6 5.6M2.2 9.8l9.6-5.6"/>',
};

export function icon(name: string, size = 14): string {
  return `<svg viewBox="0 0 14 14" width="${size}" height="${size}" aria-hidden="true">${ICONS[name] ?? ''}</svg>`;
}

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Play an element's exit animation (the `.leaving` class in styles.css) and
 * then remove it. The element stops taking input at once, so callers can
 * treat it as gone; opening something new in the same host may clear it early.
 */
export function dismiss(el: HTMLElement, ms = 160) {
  if (reducedMotion()) {
    el.remove();
    return;
  }
  el.classList.add('leaving');
  window.setTimeout(() => el.remove(), ms);
}
