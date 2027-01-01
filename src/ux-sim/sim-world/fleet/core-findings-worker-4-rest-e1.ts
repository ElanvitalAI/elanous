// Preserve both the fleet PR admission checks and the already-delivered worker path.
import { salvagePush, type SalvagePushOps, type SalvagePushPolicy } from '../../../worker/capsule-salvage-push.js';
import { simWorldScenarios as readyScenes } from './fleet-pr-open-ready.js';
import { simWorldScenarios as workerScenes } from './core-findings-worker-4.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const POLICY: SalvagePushPolicy = { remote: 'origin', branchPrefix: 'capsule/', titlePrefix: 'capsule:' };
const BASE = 'base-sha';

function fakeOps(opened: Array<{ draft: boolean | undefined; body: string; head: string }>): SalvagePushOps {
  return {
    git(args) {
      const command = args.join(' ');
      if (command.startsWith('rev-list --count ')) return '1';
      if (command.startsWith('symbolic-ref --quiet --short')) return 'origin/main';
      if (command.startsWith('rev-parse ')) return 'head-sha';
      return '';
    },
    openDraftPr(input) {
      opened.push({ draft: input.draft, body: input.body, head: input.head });
      return `https://example.invalid/pull/${opened.length}`;
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-WORKER-4-REST-E1',
  title: 'Fleet ready checks and worker pregate remain enforced',
  async run(ctx) {
    ctx.readProduct('src/worker/capsule-salvage-push.ts');
    ctx.readProduct('src/worker/fleet-child-harness.ts');

    const ready = readyScenes.find(scene => scene.id === 'FLEET-PR-OPEN-READY');
    if (!ready) return simWorldFailure('missing-fleet-ready-scene');
    const readyResult = await ready.run(ctx);
    if (readyResult.ok !== true) return simWorldFailure('fleet-ready-check-failed', JSON.stringify(readyResult));

    const worker = workerScenes.find(scene => scene.id === 'CORE-FINDINGS-WORKER-4');
    if (!worker) return simWorldFailure('missing-worker-scene');
    const workerResult = await worker.run(ctx);
    if (workerResult.ok !== true) return simWorldFailure('worker-check-failed', JSON.stringify(workerResult));

    const opened: Array<{ draft: boolean | undefined; body: string; head: string }> = [];
    const ops = fakeOps(opened);
    const readyInput = salvagePush({
      id: 'e1-ready',
      goal: 'Synthetic E1 ready input',
      goalId: 'CORE-FINDINGS-WORKER-4-REST-E1',
      baseSha: BASE,
      commit: 'head-ready',
      end: { state: 'done', turns: 1, sessionId: 'sim-ready', reply: 'done', reason: 'done' },
      policy: POLICY,
      ops,
      pregate: { green: true, status: 'GREEN', host: 'sim' },
    });
    const red = salvagePush({
      id: 'e1-red',
      goal: 'Synthetic E1 red input',
      goalId: 'CORE-FINDINGS-WORKER-4-REST-E1',
      baseSha: BASE,
      commit: 'head-red',
      end: { state: 'done', turns: 1, sessionId: 'sim-red', reply: 'done', reason: 'done' },
      policy: POLICY,
      ops,
      pregate: { green: false, reason: 'pregate failed: literal red' },
    });
    const unverified = salvagePush({
      id: 'e1-unverified',
      goal: 'Synthetic E1 unverified input',
      goalId: 'CORE-FINDINGS-WORKER-4-REST-E1',
      baseSha: BASE,
      commit: 'head-unverified',
      end: { state: 'done', turns: 1, sessionId: 'sim-unverified', reply: 'done', reason: 'done' },
      policy: POLICY,
      ops,
    });

    // C1: the existing gate still permits ready only for a done capsule with literal GREEN proof.
    const c1 = readyInput.pushed && readyInput.prUrl && opened[0]?.draft === false &&
      opened[0].body.includes('Pregate: GREEN (GREEN on sim) — opened ready for review.') &&
      red.pushed && red.prUrl && opened[1]?.draft === true &&
      opened[1].body.includes('Draft reason: pregate failed: literal red') &&
      unverified.pushed && unverified.prUrl && opened[2]?.draft === true &&
      opened[2].body.includes('Draft reason: no pregate receipt yet — run pregate before landing.');

    // E1: the already-delivered worker behavior remains pinned: each qualifying result opens exactly one PR.
    const e1 = opened.length === 3 &&
      readyInput.line === 'salvaged to https://example.invalid/pull/1 (ready · capsule/e1-ready)' &&
      red.line === 'salvaged to https://example.invalid/pull/2 (draft · capsule/e1-red)' &&
      unverified.line === 'salvaged to https://example.invalid/pull/3 (draft · capsule/e1-unverified)';

    // U1: a synthetic input at the real salvage entry point cannot turn RED or unknown into ready.
    const u1 = opened.every((request) => request.head.startsWith('capsule/e1-')) &&
      opened.slice(1).every((request) => request.draft === true);

    ctx.recorder.event('fleet.core-findings-worker-4-rest-e1', { ready: 'passed', worker: 'passed', c1: Boolean(c1), e1: Boolean(e1), u1: Boolean(u1) });
    ctx.recorder.event('simkit.metric', { tasks: 3, completed: [c1, e1, u1].filter(Boolean).length });
    if (!c1) return simWorldFailure('C1 gate widened or existing check missing', JSON.stringify({ readyInput, red, unverified, opened }));
    if (!e1) return simWorldFailure('E1 prior worker behavior changed', JSON.stringify({ readyInput, red, unverified, opened }));
    if (!u1) return simWorldFailure('U1 synthetic input bypassed the gate', JSON.stringify({ opened }));
    return { ok: true };
  },
}];
