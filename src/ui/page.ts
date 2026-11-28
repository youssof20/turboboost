// Shared shell for the parked pages: a back button, a title, and a scroll area.
// Settings is the way in; the Tuning lab and Diagnostics open from its Advanced section and go back to it.

import type { App, Screen } from '../app.ts';
import { h } from './dom.ts';

export function pageShell(app: App, title: string, current: Screen, body: HTMLElement): HTMLElement {
  const back = current === 'setup' ? () => app.go('drive') : () => app.go(app.isParked() ? 'setup' : 'drive');
  return h(
    'section',
    { id: current, class: 'screen' },
    h(
      'div',
      { class: 'pagebar' },
      h('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Back', onclick: back }, '←'),
      h('h1', {}, title),
    ),
    h('div', { class: 'page' }, body),
  );
}
