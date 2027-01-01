// GOAL-CASE-REPAIR-088FB0BB-6172-1-PROOF — Lane-cap holds identify the affected lane and budget.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit, type DispatchReport, type Job } from '../../../kit/gate-desk/index.js';
import { verdictHolds, type RoomReason } from '../../../kit/gate-desk/verdict-wait.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export function exerciseLaneCapHold(root: string) {
  const now = Date.parse('2026-12-23T12:00:00Z');
  const store = fileDeskStore(root, () => now);
  const baseKinds = parseJobKinds(readFileSync(resolve('graphs/policies/job-kinds.yaml'), 'utf8'));
  const baseLight = baseKinds.kinds.get('pregate-light')!;
  const kinds = {
    ...baseKinds,
    kinds: new Map([...baseKinds.kinds, ['pregate-heavy', { ...baseLight, id: 'pregate-heavy', slots: 2 }]]),
  };
  const occupied = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: 'occupied', head: 'a'.repeat(40) } }, now - 600_000).job;
  store.write({ ...occupied, status: 'running', host: 'host-a', runner: { host: 'hq', pid: null }, startedAt: new Date(now - 300_000).toISOString() });
  const held = submit(store, kinds, { kind: 'pregate-heavy', by: 'sim', params: { pr: 'held', head: 'b'.repeat(40) } }, now - 1_200_000).job;
  const report = dispatchOnce(store, kinds, {
    nowMs: now,
    runnerHost: 'hq',
    alive: () => true,
    kill: () => {},
    launch: () => 1,
    room: (lane) => lane === 'pregate' ? [{ host: 'host-a', free: 4 }] : [],
    registryHosts: () => new Set(['host-a']),
    laneCap: (lane) => lane === 'pregate' ? 2 : null,
  });
  const lanes: readonly RoomReason[] = [
    { lane: 'pregate', roomZero: { overloaded: 3 } },
    { lane: 'test-run', roomZero: { unrelated: 7 } },
  ];
  return { held, report, verdict: verdictHolds(store.open(), report, lanes), current: store.read(held.key) };
}

const diagnostic = { lane: 'pregate', cap: 2, occupiedSlots: 1, remainingBudget: 1, requiredSlots: 2 } as const;
const why = 'lane cap (lane=pregate; cap=2; occupied slots=1; remaining budget=1; required slots=2)';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-088FB0BB-6172-1-PROOF',
  title: 'Lane-cap holds identify the affected lane and budget',
  async run(ctx) {
    const result = exerciseLaneCapHold(ctx.universeRoot);
    ctx.recorder.event('lane-cap-hold', result);
    const waiting = result.report.waiting?.find(row => row.key === result.held.key);
    const hold = result.verdict?.find(row => row.id === result.held.key);
    if (!waiting || waiting.code !== 'lane cap' || JSON.stringify(waiting.laneCap) !== JSON.stringify(diagnostic) || waiting.why !== why)
      return simWorldFailure(`lane-cap diagnostic mismatch: ${JSON.stringify(waiting)}`);
    if (!hold || hold.code !== 'lane cap' || hold.laneCap?.lane !== 'pregate' || hold.why !== `${why} (pregate:overloaded=3)` || hold.why.includes('test-run:unrelated'))
      return simWorldFailure(`lane-cap verdict evidence mismatch: ${JSON.stringify(hold)}`);
    if (diagnostic.remainingBudget <= 0 || diagnostic.requiredSlots <= diagnostic.remainingBudget || result.report.launched.length !== 0 || result.current?.status !== 'queued')
      return simWorldFailure(`lane-cap over-admitted queued job: ${JSON.stringify({ launched: result.report.launched, status: result.current?.status })}`);
    return { ok: true };
  },
}];

export type LaneCapProof = { readonly report: DispatchReport; readonly held: Job };
