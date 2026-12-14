import type { SimWorldScenario } from '../types.js';
import { browserSpacesRig } from './desktop-browser-spaces-handoff.js';

const reopen: SimWorldScenario['run'] = async (ctx) => {
  const { pane, views } = browserSpacesRig(ctx.universeRoot);
  const failures: string[] = [];
  const check = (name: string, actual: unknown, expected: unknown) => {
    ctx.recorder.event('desktop.check', { name, actual, expected });
    if (actual !== expected) failures.push(name);
  };
  pane.show(false);
  const [toolbar, first] = views;
  const press = (key: string, shift = false) => {
    toolbar!.emit('before-input-event', { preventDefault() {} }, {
      type: 'keyDown', key, shift, meta: process.platform === 'darwin', control: process.platform !== 'darwin',
    });
  };

  await first!.loadURL('https://first.example/home');
  await first!.loadURL('https://first.example/article');
  pane.newPersonTab('https://second.example/home');
  await views.at(-1)!.loadURL('https://second.example/article');
  pane.newPersonTab('https://third.example/home');
  await views.at(-1)!.loadURL('https://third.example/article');
  await pane.agentAction('open', { url: 'https://agent.example/work' });
  pane.selectPersonTab(2);
  press('w');
  press('w');
  press('w');
  pane.show(false);

  press('t', true);
  const restoredFirst = views.at(-1)!;
  check('last closed tab reopens first', restoredFirst.getURL(), 'https://first.example/article');
  press('[');
  check('first tab Back uses restored history', restoredFirst.getURL(), 'https://first.example/home');

  press('t', true);
  const restoredSecond = views.at(-1)!;
  check('second tab reopens next', restoredSecond.getURL(), 'https://second.example/article');
  press('[');
  check('second tab Back uses restored history', restoredSecond.getURL(), 'https://second.example/home');

  press('t', true);
  const restoredThird = views.at(-1)!;
  check('third tab reopens last', restoredThird.getURL(), 'https://third.example/article');
  press('[');
  check('third tab Back uses restored history', restoredThird.getURL(), 'https://third.example/home');

  press('t', true);
  check('the agent tab was never in the closed stack', views.at(-1) === restoredThird, true);
  return failures.length ? { ok: false, diff: failures.join("\n") } : { ok: true };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'BROWSER-REOPEN-CLOSED-TAB', title: 'Reopen three browser tabs with back history', run: reopen },
  { id: 'GOAL-LAND-REPAIR-45905-PROOF', title: 'Reopen three browser tabs with back history', run: reopen },
];
