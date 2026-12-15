import type { SimWorldScenario } from '../types.js';
import { browserSpacesRig } from './desktop-browser-spaces-handoff.js';

const run: SimWorldScenario['run'] = async ctx => {
  const { pane, views } = browserSpacesRig(ctx.universeRoot);
  const failures: string[] = [];
  const check = (name: string, actual: unknown, expected: unknown) => {
    ctx.recorder.event('desktop.check', { name, actual, expected });
    if (actual !== expected) failures.push(name);
  };
  const instrument = (view: typeof views[number], audible = false) => {
    let closed = false;
    Object.assign(view, {
      isCurrentlyAudible: () => audible,
      close: () => { closed = true; },
      isDestroyed: () => closed,
    });
    return view;
  };
  // Use a short deadline on this pane only. Exercise the actual timer, selection and navigation history.
  Object.assign(pane['policy'], { chrome: { ...pane['policy'].chrome, tabSleepIdleMs: 20 } });
  pane.show(false);
  const first = instrument(views[1]!);
  await first.loadURL('https://first.example/home');
  await first.loadURL('https://first.example/article');
  pane.newPersonTab('https://pin.example/');
  const pin = instrument(views.at(-1)!);
  pane.togglePin(1);
  pane.newPersonTab('https://audio.example/');
  const audio = instrument(views.at(-1)!, true);
  pane.newPersonTab('https://form.example/');
  const form = instrument(views.at(-1)!);
  form.executeJavaScript = async () => false;
  pane.newPersonTab('https://active.example/');
  const active = instrument(views.at(-1)!);
  pane['quietAgentTab']('agent', 'https://agent.example/work');
  const agent = instrument(views.at(-1)!);
  await agent.loadURL('https://agent.example/work');
  check('no immediate discard', first.isDestroyed(), false);
  await Bun.sleep(60);
  check('idle renderer released', first.isDestroyed(), true);
  check('agent stays live', agent.isDestroyed(), false);
  check('active stays live', active.isDestroyed(), false);
  check('pinned stays live', pin.isDestroyed(), false);
  check('playing stays live', audio.isDestroyed(), false);
  check('editable page stays live', form.isDestroyed(), false);
  const strip = views[0]!.toolbarStates.filter(s => s.tabs).at(-1)?.tabs as Array<Record<string, unknown>>;
  check('sleeping in original slot', strip?.[1]?.sleeping, true);
  check('address retained', strip?.[1]?.url, 'https://first.example/article');
  pane.selectPersonTab(1);
  const restored = views.at(-1)!;
  check('fresh view', restored !== agent && restored !== first, true);
  check('address restored', restored.getURL(), 'https://first.example/article');
  if (restored.navigationHistory.canGoBack()) restored.navigationHistory.goBack();
  check('back history restored', restored.getURL(), 'https://first.example/home');
  pane['disposeTabs']();
  return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'BROWSER-TAB-SLEEP', title: 'Release idle browser tabs and restore history on selection', run },
  { id: 'GOAL-LAND-REPAIR-46641-PROOF', title: 'Verify browser tab sleep and wake on selection', run },
];
