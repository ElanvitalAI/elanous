// RTCU-SCREEN-AR-GUIDE-SCHEMA — test universe: a fake OS executor drives the real Screen AR guide engine over
// the real permissions.guide.yaml. Scripted cases: element found → done · element missing → centre bubble ·
// stale grant (granted, not verified) → never done · focus away → re-guide · timeout → needs-human (no next
// step) · unknown schema field / OS out of range → load refused · executor with an input method → refused.
// No real input, no overlay window, no network: the executor and the clock are in memory.
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import {
  runGuide, type FocusInfo, type OverlayCommand, type ProbeResult, type ScreenArClock, type ScreenArEventKind, type ScreenArExecutor,
} from '../../../../apps/desktop/src/screen-ar/guide-engine.js';
import { loadGuideYaml, parseGuide, planGuide, type PlannedStep, type ScreenArGuide } from '../../../../apps/desktop/src/screen-ar/guide-schema.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

type Fields = Record<string, unknown>;
export const GUIDE_PATH = new URL('../../../../apps/desktop/guides/screen-ar/permissions.guide.yaml', import.meta.url);

export function fakeClock(): ScreenArClock & { t: number } {
  const clock = { t: 0, now: () => clock.t, sleep: async (ms: number) => { clock.t += ms; await Promise.resolve(); } };
  return clock;
}

export interface FakeExecutorScript {
  /** Step ids whose element the fake AX/UIA tree does not contain. */
  missing?: readonly string[];
  /** probe answer for key at its n-th call (0-based). Default: granted+verified on the 3rd call. */
  probe?: (key: string, n: number) => ProbeResult;
  /** focus at the n-th call for the current pane. Default: on the pane, on the target. */
  focus?: (pane: string, n: number) => FocusInfo;
}

/** In-memory executor. `calls` lists every method the engine touched — the input-0 evidence. */
export function fakeExecutor(window: [number, number, number, number], script: FakeExecutorScript = {}) {
  const calls: string[] = [];
  const links: string[] = [];
  const overlays: OverlayCommand[] = [];
  const probeCount = new Map<string, number>();
  let focusCount = 0;
  let pane = '';
  const [x, y, w, h] = window;
  const executor: ScreenArExecutor = {
    async openLink(url) { calls.push('openLink'); links.push(url); focusCount = 0; },
    async locate(planned: PlannedStep) {
      calls.push('locate');
      pane = 'pane_title' in planned.os ? planned.os.pane_title : 'Settings';
      const win = { title: pane, rect: { x, y, w, h } };
      if (script.missing?.includes(planned.step.id)) return { error: 'element-not-found', window: win };
      return { rect: { x: x + w - 80, y: y + 120, w: 40, h: 22 }, window: win };
    },
    async probe(key) {
      calls.push('probe');
      const n = probeCount.get(key) ?? 0;
      probeCount.set(key, n + 1);
      return script.probe ? script.probe(key, n) : { granted: n >= 2, verified: n >= 2 };
    },
    async focus() { calls.push('focus'); const n = focusCount++; return script.focus ? script.focus(pane, n) : { window: pane }; },
    async showOverlay(cmd) { calls.push('showOverlay'); overlays.push(cmd); },
    async clearOverlay() { calls.push('clearOverlay'); },
  };
  return { executor, calls, links, overlays };
}

export function loadPermissionsGuide(): ScreenArGuide {
  const loaded = loadGuideYaml(readFileSync(GUIDE_PATH, 'utf8'));
  if (!loaded.ok) throw new Error('permissions.guide.yaml refused: ' + loaded.errors.join('; '));
  return loaded.guide;
}

const ALLOWED_CALLS = new Set(['openLink', 'locate', 'probe', 'focus', 'showOverlay', 'clearOverlay']);

export async function runGuideSchemaScene(seed: () => number, onEvent: (kind: string, data: Fields) => void = () => {}): Promise<SimWorldScenarioOutcome> {
  const checks: [string, unknown, unknown][] = [];
  const same = (label: string, actual: unknown, expected: unknown) => checks.push([label, actual, expected]);
  const origin = Math.floor(seed() * 300);
  const window: [number, number, number, number] = [origin, origin, 780, 560];
  const allCalls: string[] = [];
  const run = async (version: string, script: FakeExecutorScript = {}, platform: 'macos' | 'windows' = 'macos', guide = loadPermissionsGuide()) => {
    const events: [ScreenArEventKind, Fields][] = [];
    const fake = fakeExecutor(window, script);
    const result = await runGuide({ guide, host: { platform, version }, executor: fake.executor, clock: fakeClock(), pollMs: 1000,
      record: (kind, data) => { events.push([kind, data]); onEvent(kind, data); } });
    allCalls.push(...fake.calls);
    return { result, events, kinds: events.map(([kind]) => kind), ...fake };
  };
  const guide = loadPermissionsGuide();

  // U1 · macOS 27.2: every element found, every probe verified → done; Accessibility variant chosen.
  {
    const r = await run('27.2');
    same('27.2 done', r.result, { status: 'done', steps: ['screen-capture', 'accessibility', 'input-monitoring', 'microphone'] });
    same('27.2 overlays point at real rects', r.overlays.map(cmd => cmd.kind), ['point', 'point', 'point', 'point']);
    same('27.2 links', r.links.map(link => link.split('?')[1]), ['Privacy_ScreenCapture', 'Privacy_Accessibility', 'Privacy_ListenEvent', 'Privacy_Microphone']);
  }
  // U1 · macOS 27.3: same permission, Override variant (same link, other pane title).
  {
    const r = await run('27.3.1');
    same('27.3 picks override', r.result.status === 'done' ? r.result.steps[1] : r.result, 'app-protection-override');
    const plan = planGuide(guide, { platform: 'macos', version: '27.3' });
    same('27.3 override pane', plan.ok ? plan.steps.map(row => 'pane_title' in row.os ? row.os.pane_title : '')[1] : plan, 'System & App Protection Override');
  }
  // U1 · Windows: the single example row, probe privacy.microphone.
  {
    const probed: string[] = [];
    const r = await run('10.0.26100', { probe: (key, n) => { probed.push(key); return { granted: n >= 1, verified: n >= 1 }; } }, 'windows');
    same('windows plan', [r.result, [...new Set(probed)], r.links], [{ status: 'done', steps: ['microphone-windows'] }, ['privacy.microphone'], ['ms-settings:privacy-microphone']]);
  }
  // E1 · element missing → bubble at window centre, no guessed rect; still completes on a verified probe.
  {
    const r = await run('27.2', { missing: ['input-monitoring'] });
    const bubble = r.overlays.find(cmd => cmd.kind === 'bubble');
    same('missing → bubble', [r.result.status, bubble?.kind, bubble && 'anchor' in bubble ? bubble.anchor : null, bubble && 'rect' in bubble],
      ['done', 'bubble', 'window-center', false]);
  }
  // E1 · stale grant: preflight true, real trial false → never done, stale-grant once, then needs-human; no next step.
  {
    const r = await run('27.2', { probe: key => key === 'tcc.accessibility' ? { granted: true, verified: false } : { granted: true, verified: true } });
    same('stale grant → needs-human', r.result, { status: 'needs-human', step: 'accessibility', reason: 'timeout', done: ['screen-capture'] });
    same('stale grant events', [r.kinds.filter(kind => kind === 'stale-grant').length, r.kinds.includes('needs-human'), r.links.length], [1, true, 2]);
  }
  // E1 · focus leaves the pane, then comes back → one re-guide, step completes.
  {
    const r = await run('27.2', {
      probe: (key, n) => key === 'tcc.screen-capture' ? { granted: n >= 4, verified: n >= 4 } : { granted: true, verified: true },
      focus: (pane, n) => n === 1 ? { window: 'Finder' } : n === 3 ? { window: pane, element: { title: 'Other App' } } : { window: pane },
    });
    const reguides = r.events.filter(([kind]) => kind === 'reguide').map(([, data]) => data.focus_window);
    same('focus away → reguide', [r.result.status, reguides], ['done', ['Finder', 'Screen & System Audio Recording']]);
  }
  // E1 · timeout → needs-human with a doctor row, and the next step is never opened.
  {
    const r = await run('27.2', { probe: () => ({ granted: false, verified: false }) });
    const human = r.events.find(([kind]) => kind === 'needs-human')?.[1];
    same('timeout → needs-human', [r.result, human?.doctor, human?.reason, r.links.length],
      [{ status: 'needs-human', step: 'screen-capture', reason: 'timeout', done: [] }, true, 'timeout', 1]);
  }
  // E1 · probe throws → needs-human (probe-failed), not a silent pass.
  {
    const r = await run('27.2', { probe: () => { throw new Error('helper gone'); } });
    same('probe throws → needs-human', r.result, { status: 'needs-human', step: 'screen-capture', reason: 'probe-failed', done: [] });
  }
  // E1 · schema: unknown field refused · OS range out of reach refused · overlapping ranges refused.
  {
    const text = readFileSync(GUIDE_PATH, 'utf8');
    const unknown = loadGuideYaml(text.replace('timeout_s: 180', 'timeout_s: 180\n    click_for_user: true'));
    same('unknown field refused', [unknown.ok, !unknown.ok && unknown.errors.some(e => e.includes('click_for_user'))], [false, true]);
    const floor = parseGuide({ ...guide, steps: guide.steps.map(step => step.id === 'accessibility' ? { ...step, os: { macos: { ...step.os.macos!, min_os: '26.0' } } } : step) });
    const old = floor.ok ? await run('25.6', {}, 'macos', floor.guide) : null;
    same('OS out of range refused', [old?.result.status, old?.result.status === 'refused' ? old.result.reason : null, old?.links.length], ['refused', 'os-out-of-range', 0]);
    const overlap = parseGuide({ ...guide, steps: guide.steps.map(step => step.id === 'accessibility' ? { ...step, os: { macos: { ...step.os.macos!, max_os: '27.4' } } } : step) });
    same('overlapping range refused', overlap.ok, false);
  }
  // E1 · an executor that can click is refused before any step (input 0 by construction).
  {
    const fake = fakeExecutor(window);
    const armed = Object.assign(Object.create(fake.executor) as object, { click: () => {} }) as unknown as ScreenArExecutor;
    const result = await runGuide({ guide, host: { platform: 'macos', version: '27.2' }, executor: armed, record: (kind, data) => onEvent(kind, data), clock: fakeClock() });
    same('executor with input refused', [result.status, fake.calls], ['refused', []]);
  }
  same('input 0: only pointing calls', [...new Set(allCalls)].filter(name => !ALLOWED_CALLS.has(name)), []);

  const failed = checks.filter(([, actual, expected]) => !isDeepStrictEqual(actual, expected));
  if (failed.length) {
    const [label, actual, expected] = failed[0];
    return simWorldFailure(`${label}: got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`, label);
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-SCREEN-AR-GUIDE-SCHEMA',
  title: 'Screen AR guide: schema, OS-range step pick, verified-only progress, re-guide, needs-human, input 0',
  async run(ctx) {
    ctx.recorder.event('desktop.screen-ar.scene', { universe: 'test', executor: 'fake', guide: 'permissions' });
    return runGuideSchemaScene(ctx.random, (kind, data) => ctx.recorder.event('desktop.screen-ar.' + kind, data));
  },
}];
