import { join } from 'node:path';
import { pregateKpiRow, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { lookAtVerdicts } from '../../../kit/gate-desk/verdict-wait.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { gateDeskScaleWith } from '../../../loop-agent/v3/kind-runners.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-6C788CF1B1E17CB4F484-6806-PROOF',
  title: 'Recorded capacity hold is classified and server waits do not create repairs',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'gate');
    const beforeState = process.env.ELANOUS_STATE_DIR, beforeLedger = process.env.RESOURCE_FACTS_LEDGER;
    process.env.ELANOUS_STATE_DIR = root;
    process.env.RESOURCE_FACTS_LEDGER = join(root, 'resources.jsonl');
    try {
      const start = Date.parse('2026-12-23T12:00:00Z');
      const store = liveDeskStore(root);
      const { job } = submit(store, loadJobKinds(), { kind: 'pregate-light', by: 'sim', params: { pr: '6806', head: 'a'.repeat(40) } }, start);
      const why = 'room-0, spot draining, spot-gcp-12231803-ad029f8b busy (2 slots), spot-gcp-12231850-928b91e4 busy (2 slots), spot-gcp-12240239-136c5c70 busy (2 slots), spot-gcp-12240339-1f9decdb busy (2 slots), spot-gcp-12240339-c86b76f4 busy (2 slots)';
      // source: src/kit/gate-desk/verdict-wait.test.ts — independent policy fixture for the recorded verdict event.
      const policy = { lateMs: 1200000, settleMs: 1800000, restMs: 21600000, idsMax: 200, repairsMax: 2, windowMs: 3600000 };
      const result = lookAtVerdicts([job], { waiting: [{ key: job.key, kind: job.kind, lane: 'pregate', why }] }, [], null, policy, new Date('2026-12-23T12:20:00Z'));
      ctx.recorder.event('recorded-dispatch-event', { why, verdict: result });
      if (result.steps[0]?.code !== 'no lane room' || result.steps[0]?.way !== 'gate-room-request' || result.steps[0]?.why !== why || result.steps[0]?.count !== 1)
        return { ok: false, reason: 'recorded hold was not classified as capacity', diff: JSON.stringify(result.steps) };
      const said: string[] = [];
      const tick = gateDeskScaleWith({ tellServers: (body, key) => { said.push(`${key} | ${body}`); return true; }, mailbox: () => ({}), pregateKpi: () => pregateKpiRow([], [], start),
        boundary: { room: () => [], laneCap: () => 0, launch: () => { throw new Error('zero room cannot launch'); } } });
      const run = async (at: string) => (await tick({ stateRoot: root, nowMs: Date.parse(at) })).summary as any;
      const first = await run('2026-12-23T12:20:00Z');
      const second = await run('2026-12-23T12:50:00Z');
      const third = await run('2026-12-23T13:20:00Z');
      const fourth = await run('2026-12-24T01:22:00Z');
      const inbox = failures(root);
      ctx.recorder.event('real-loop', { first: first.verdict, second: second.verdict, third: third.verdict, fourth: fourth.verdict, said, inbox });
      if (first.verdict.steps[0]?.code !== 'lane cap' || third.verdict.results[0]?.way !== 'repair' || third.verdict.results[0]?.ok !== true || said.length !== 1 || !said[0]?.includes('1 checks wait for a server since 2026-12-23T12:00Z (80 min)') || inbox.length !== 0)
        return { ok: false, reason: 'server wait opened a repair or was not told once', diff: JSON.stringify({ said, inbox, first: first.verdict, third: third.verdict }) };
      return { ok: true };
    } finally {
      if (beforeState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = beforeState;
      if (beforeLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = beforeLedger;
    }
  },
}];
