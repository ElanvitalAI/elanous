// 칸: FU-RECOVERY-D8BF98DFF6D562AA8BE7-4825 · SCENE-AUTHOR-B33F82C5E14B5AEEAC1913DF
// GOAL-FU-RECOVERY-D8BF98DFF6D562AA8BE7-4825-PROOF — gate-verdict:avoided keeps the real wait evidence.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { lookAtVerdicts, type RoomReason } from '../../../kit/gate-desk/verdict-wait.js';
import { withAct } from '../../../kit/flow-step/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-23T12:00:00Z');
const EXPECTED_DISPATCH_WHY = 'avoid: avoided, busy: cheap check running, full: room-0 (available 0, need 1)';
const EXPECTED_VERDICT_WHY = `${EXPECTED_DISPATCH_WHY} (pregate:overloaded=3)`;

function exerciseGateVerdict(root: string) {
  const store = fileDeskStore(root, () => NOW);
  const kinds = parseJobKinds(readFileSync(resolve('graphs/policies/job-kinds.yaml'), 'utf8'));
  const runningCheapCheck = submit(store, kinds, {
    kind: 'cheap-check', by: 'sim', params: { pr: '1', head: 'a'.repeat(40), main: 'b'.repeat(40) },
  }, NOW - 60_000).job;
  store.write({ ...runningCheapCheck, status: 'running', host: 'busy', startedAt: new Date(NOW - 60_000).toISOString(), runner: { host: 'sim', pid: null } });
  const queuedPregate = submit(store, kinds, {
    kind: 'pregate-light', by: 'sim', params: { pr: '2', head: 'c'.repeat(40), main: 'd'.repeat(40), avoid_hosts: 'avoid', head_move_not_measured: '1' },
  }, NOW - 1_200_000).job;
  const report = dispatchOnce(store, kinds, {
    nowMs: NOW,
    runnerHost: 'hq',
    alive: () => true,
    kill: () => {},
    launch: () => { throw new Error('the held pregate must not launch'); },
    room: () => [
      { host: 'avoid', free: 2, slotCap: 2 },
      { host: 'busy', free: 2, slotCap: 2 },
      { host: 'full', free: 0, slotCap: 2 },
    ],
    registryHosts: () => new Set(['avoid', 'busy', 'full']),
  });
  const policy = { lateMs: 1_200_000, settleMs: 1_800_000, restMs: 21_600_000, idsMax: 200, repairsMax: 2, windowMs: 3_600_000 };
  const lanes: readonly RoomReason[] = [{ lane: 'pregate', roomZero: { overloaded: 3 } }];
  const jobs = store.open();
  const verdict = lookAtVerdicts(jobs, report, lanes, null, policy, new Date(NOW));
  const first = verdict.steps[0];
  const settled = first ? lookAtVerdicts(jobs, report, lanes, withAct(verdict.row, first), policy, new Date(NOW + 1_800_000)) : null;
  const recheck = settled ? lookAtVerdicts(jobs, report, lanes, settled.row, policy, new Date(NOW + 1_800_001)) : null;
  return { report, queuedPregate, verdict, settled, recheck, held: store.read(queuedPregate.key) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-D8BF98DFF6D562AA8BE7-4825-PROOF',
  title: 'Gate verdict preserves avoided, cheap-check-running, and room-0 evidence',
  async run(ctx) {
    const observed = exerciseGateVerdict(ctx.universeRoot);
    const waiting = observed.report.waiting?.find(row => row.key === observed.queuedPregate.key);
    const first = observed.verdict.steps[0];
    const checks = [
      ['real entry point reports literal host evidence', waiting?.why === EXPECTED_DISPATCH_WHY && waiting.code === 'no lane room'],
      ['gate-verdict:avoided asks for room and retains the queued job', first?.why === EXPECTED_VERDICT_WHY && first.way === 'gate-room-request' && observed.held?.status === 'queued'],
      ['the next look uses the closed-hosts recheck', observed.recheck?.steps[0]?.way === 'closed-hosts-recheck'],
    ] as const;
    ctx.recorder.event('gate-verdict.recovery', { expected: { dispatchWhy: EXPECTED_DISPATCH_WHY, verdictWhy: EXPECTED_VERDICT_WHY, recheckWay: 'closed-hosts-recheck' }, observed: { waiting, first, settled: observed.settled, recheck: observed.recheck, held: observed.held }, checks });
    const failed = checks.find(([, ok]) => !ok);
    if (failed) return simWorldFailure(`${failed[0]}: expected literal gate evidence`, JSON.stringify({ waiting, first, settled: observed.settled, recheck: observed.recheck, held: observed.held }));
    return { ok: true };
  },
}];
