// Synthetic dispatch events enter the shipped verdict evaluator, using a real desk ledger.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { lookAtVerdicts, serverWait } from '../../../kit/gate-desk/verdict-wait.js';
import { withAct } from '../../../kit/flow-step/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-4A50956E87F73B2A6B35-6087-PROOF',
  title: 'A combined capacity hold is routed as a server wait',
  async run(ctx) {
    const start = Date.parse('2026-12-23T12:00:00Z');
    const store = fileDeskStore(ctx.universeRoot, () => start);
    const kinds = parseJobKinds(readFileSync(resolve('graphs/policies/job-kinds.yaml'), 'utf8'));
    const queued = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '2', head: 'c'.repeat(40) } }, start).job;
    const running = submit(store, kinds, { kind: 'cheap-check', by: 'sim', params: { pr: '1', head: 'a'.repeat(40), main: 'b'.repeat(40) } }, start).job;
    store.write({ ...running, status: 'running', host: 'busy', startedAt: new Date(start).toISOString(), runner: { host: 'test', pid: null } });
    const why = 'avoided, room-0, cheap check running, spot draining, spot-gcp-12231858-2680da7e busy (2 slots), spot-gcp-12240239-136c5c70 busy (2 slots), spot-gcp-12240339-c86b76f4 busy (2 slots)';
    const dispatch = { waiting: [{ key: queued.key, kind: queued.kind, why }] };
    // source: src/ux-sim/sim-world/supervisors/goal-case-repair-d8bf98df-4825-1-proof.ts
    const policy = { lateMs: 1200000, settleMs: 1800000, restMs: 21600000, idsMax: 200, repairsMax: 2, windowMs: 3600000 };
    const at = (minutes: number) => new Date(start + minutes * 60_000);
    const look = (last: Parameters<typeof lookAtVerdicts>[3], minutes: number) => lookAtVerdicts(store.open(), dispatch, [], last, policy, at(minutes));
    const first = look(null, 20);
    const step1 = first.steps[0];
    if (!step1 || step1.code !== 'no lane room' || step1.way !== 'gate-room-request' || step1.why !== why || first.row.value !== null)
      return simWorldFailure('combined wait was not identified as capacity', JSON.stringify(first));
    const settled1 = look(withAct(first.row, step1), 51);
    const second = look(settled1.row, 51);
    const step2 = second.steps[0];
    if (!step2 || step2.code !== 'no lane room' || step2.way !== 'closed-hosts-recheck')
      return simWorldFailure('capacity recheck was not selected', JSON.stringify(second));
    const settled2 = look(withAct(second.row, step2), 82);
    const third = look(settled2.row, 82);
    const notice = serverWait(third.row, third.steps, at(82));
    ctx.recorder.event('capacity-verdict', { first, second, third, notice });
    if (third.steps[0]?.way !== 'repair' || third.steps[0]?.code !== 'no lane room' || notice?.key !== 'checks-wait-for-a-server:2026-12-23T12:00' || notice?.line !== `1 checks wait for a server since 2026-12-23T12:00Z (82 min): ${why}`)
      return simWorldFailure('server wait notification mismatch', JSON.stringify({ third, notice }));
    const unread = lookAtVerdicts(store.open(), null, [], third.row, policy, at(83));
    if (unread.row.held !== null || unread.steps.length !== 0)
      return simWorldFailure('unread dispatch was treated as a measured empty queue', JSON.stringify(unread));
    return { ok: true };
  },
}];
