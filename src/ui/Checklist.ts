/**
 * Winter preparedness checklist view, shared by the main menu panel and the
 * survival assessment. Ticks are stored only in this browser (localStorage).
 * "Print" prints just the checklist (see .print-only rules in styles.css).
 */
import { h } from './dom';
import { CHECKLIST, loadChecked, saveChecked } from '../education/checklist';

export function buildChecklist(opts: { highlight?: Set<string> } = {}): HTMLElement {
  const checked = loadChecked();
  const counter = h('span', { class: 'cl-count' });
  const total = CHECKLIST.reduce((n, s) => n + s.items.length, 0);
  const updateCount = () => (counter.textContent = `${checked.size} of ${total} ready`);
  updateCount();

  const sections = CHECKLIST.map((sec) =>
    h(
      'section',
      { class: 'cl-sec' },
      h('h3', {}, sec.title),
      h(
        'ul',
        {},
        ...sec.items.map((it) => {
          const box = h('input', { type: 'checkbox', id: `cl-${it.id}` }) as HTMLInputElement;
          box.checked = checked.has(it.id);
          box.addEventListener('change', () => {
            if (box.checked) checked.add(it.id);
            else checked.delete(it.id);
            saveChecked(checked);
            updateCount();
          });
          return h(
            'li',
            { class: opts.highlight?.has(it.id) ? 'hl' : '' },
            box,
            h('label', { for: `cl-${it.id}` }, it.text),
            h('span', { class: 'cl-src' }, ...it.sources.flatMap((s, k) => {
              // Two pages from one publisher: name each page so the links are distinguishable.
              const dup = it.sources.filter((o) => o.publisher === s.publisher).length > 1;
              return [k ? ' · ' : '', h('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer', title: s.title }, dup ? `${s.publisher}: ${s.title}` : s.publisher)];
            })),
          );
        }),
      ),
    ),
  );

  const root = h(
    'div',
    { class: 'checklist' },
    h(
      'div',
      { class: 'cl-head' },
      h('p', {}, 'Real-world guidance, paraphrased from the linked public-safety pages. Tick what you already have; ticks stay in this browser only.'),
      h('div', { class: 'cl-tools' }, counter, h('button', { class: 'btn-line', onclick: () => printChecklist(root) }, 'Print checklist')),
    ),
    ...sections,
  );
  return root;
}

function printChecklist(el: HTMLElement) {
  el.classList.add('print-only');
  document.body.classList.add('printing');
  const done = () => {
    el.classList.remove('print-only');
    document.body.classList.remove('printing');
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  window.print();
  // Some browsers never fire afterprint when the dialog is dismissed quickly.
  window.setTimeout(done, 1500);
}
