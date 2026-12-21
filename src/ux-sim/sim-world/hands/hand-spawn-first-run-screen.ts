import { loadHandSpawnPolicy, loadHandsModels } from '../../../kit/hand-spawn/index.js';
import { spawnHand, type SpawnDeps } from '../../../kit/hand-spawn/live.js';
import { readScreenSignatures, screenClass } from '../../../kit/tab-health/index.js';

import type { SimWorldScenario } from '../types.js';

export async function runFirstRun(screens: string[], model = 'agy', readSequence?: string[], judge?: SpawnDeps['screenJudge'],
  probe?: { root: string; version: string; failInput?: boolean; onPrep?(): void }) {
  const actions: string[] = [];
  let index = 0;
  let reads = 0;
  const screen = () => readSequence ? readSequence[Math.min(reads++, readSequence.length - 1)]! : screens[Math.min(index, screens.length - 1)]!;
  let fed = 'version: 1\nhosts:\n  hosta: {ssh: hosta}\nseats: {}\nspaces:\n  HND: {seats: []}\n';
  const deps: SpawnDeps = {
    elsTarget: () => true,
    ...(probe ? { healthRoot: probe.root } : {}),
    run(argv, stdin) {
      if (argv[0] === 'ssh') {
        if (stdin?.includes('HANDSPAWN-PROBE')) return { status: 0, stdout: `HANDSPAWN-PROBE ${JSON.stringify({ cliVersion: probe?.version, platform: 'darwin', home: '/sim/home', cores: 18, memMb: 131072, eln: true, shellKeyEnv: [], agy: { bin: true, path: '/sim/agy', guiSession: true } })}\n`, stderr: '' };
        if (stdin?.includes('HANDSPAWN-PREP-OK')) { probe?.onPrep?.(); return { status: 0, stdout: 'HANDSPAWN-PREP-OK', stderr: '' }; }
        if (argv[6] === 'cat') return { status: 0, stdout: 'ok 1000', stderr: '' };
      }
      if (argv[0] === 'els' && argv[1] === 'new') return { status: 0, stdout: '{"address":"hosta:w/t/p"}', stderr: '' };
      if (argv[0] === 'els' && argv[1] === 'pane' && argv[2] === 'send-keys') { actions.push(argv.slice(4).join(' ')); index++; return { status: 0, stdout: '', stderr: '' }; }
      if (argv[0] === 'els' && argv[1] === 'do') { actions.push(argv[3]!); return { status: probe?.failInput ? 1 : 0, stdout: '', stderr: '' }; }
      if (argv[0] === 'eln' && argv[1] === 'secret') return { status: 0, stdout: '', stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    },
    sleep: async () => {}, now: () => 1000000, log: () => {}, elsBin: 'els', elnBin: 'eln',
    hqSsh: () => 'hq', gateDomain: () => undefined, hqSeatsRoot: () => '/sim/hq',
    registry: { rows: () => [], bind: () => {}, remove: () => {} },
    federation: { read: () => fed, write: x => { fed = x; }, lint: async () => [] },
    panes: async () => [], readScreen: async () => screen(), ...(judge ? { screenJudge: judge } : {}),
    screenClass: s => screenClass(s, readScreenSignatures()), workEvents: () => [],
    paceById: () => ({}), codexAccountOrder: () => [], releaseCell: async () => '',
  };
  const result = await spawnHand({ host: 'hosta', model, claimWaitMin: 0 }, loadHandSpawnPolicy(), loadHandsModels(), deps, () => 'wrapper', () => 'ensure');
  return { result, actions };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-SPAWN-FIRST-RUN-PASS',
  title: 'First-run dialogs clear before the first prompt',
  async run(ctx) {
    const { result, actions } = await runFirstRun(['Terms of Service', 'Choose a theme', 'Press Enter to continue', '›']);
    const ok = result.outcome === 'spawned' && actions.length === 4 && actions.slice(0, 3).every(x => x === 'Enter') && actions[3]!.includes('work next');
    ctx.recorder.event('first-run', { outcome: result.outcome, steps: result.steps, actions });
    return ok ? { ok: true } : { ok: false, reason: 'first-run sequence', diff: JSON.stringify({ result, actions }) };
  },
}, {
  id: 'HAND-SPAWN-FIRST-RUN-STUCK',
  title: 'Optional collection is declined and repeated screens are refused',
  async run(ctx) {
    const { result, actions } = await runFirstRun(['Help improve data collection\n❯ Yes\n  No']);
    const ok = result.outcome === 'refused' && result.refusals[0]?.includes('first-run-stuck') === true && actions.length === 1 && actions[0] === 'Down Enter';
    ctx.recorder.event('first-run-stuck', { outcome: result.outcome, refusals: result.refusals, actions });
    return ok ? { ok: true } : { ok: false, reason: 'first-run refusal', diff: JSON.stringify({ result, actions }) };
  },
}, {
  id: 'HAND-SCREEN-SELF-HEAL',
  title: 'An unseen CLI first screen (agy 1.6 banner ⊕ new input line) spawns with no new literal — cheap-LLM judge, then cache',
  async run(ctx) {
    const screen = ['Antigravity CLI 1.6.0', ' ┃ Auto is now the default agent mode', ' ┃ esc to dismiss', '> Auto mode: edits & safe commands auto-approved', '? for shortcuts'].join('\n');
    const store = new Map<string, unknown>();
    let calls = 0;
    const judge: SpawnDeps['screenJudge'] = () => ({
      classify: async () => { calls++; return JSON.stringify({ state: 'banner', keys: [], why: 'notice · input visible' }); },
      cache: { get: h => (store.get(h) as never) ?? null, put: (h, v) => { store.set(h, v); } },
    });
    const first = await runFirstRun([screen], 'agy', undefined, judge);
    const second = await runFirstRun([screen], 'agy', undefined, judge);
    const ok = first.result.outcome === 'spawned' && second.result.outcome === 'spawned' && calls === 1 && second.result.steps.some(s => s.includes('(cache)'));
    ctx.recorder.event('screen-self-heal', { first: first.result.steps, second: second.result.steps, calls });
    return ok ? { ok: true } : { ok: false, reason: 'screen self-heal', diff: JSON.stringify({ first: first.result, second: second.result, calls }) };
  },
}];
