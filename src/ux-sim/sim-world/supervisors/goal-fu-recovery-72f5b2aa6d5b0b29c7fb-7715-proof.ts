import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { pregateKpiRow, submit } from '../../../kit/gate-desk/index.js';
import { gateDeskScaleWith } from '../../../loop-agent/v3/kind-runners.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { lookAtVerdicts } from '../../../kit/gate-desk/verdict-wait.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-72F5B2AA6D5B0B29C7FB-7715-PROOF',
  title: 'Eight busy workers are a capacity wait, not a broken gate',
  async run(ctx) {
    const start = Date.parse('2026-12-23T12:00:00Z');
    const store = liveDeskStore(join(ctx.universeRoot, 'desk'));
    const job = submit(store, loadJobKinds(), { kind: 'pregate-light', by: 'sim', params: { pr: '1', head: 'a'.repeat(40) } }, start).job;
    const why = 'room-0, spot-aws-12260529-ca4f2bb6 busy (2 slots), spot-aws-12260559-e3967013 busy (2 slots), spot-gcp-12231803-ad029f8b busy (2 slots), spot-gcp-12231850-928b91e4 busy (2 slots), spot-gcp-12240339-1f9decdb busy (2 slots), spot-gcp-12240339-c86b76f4 busy (2 slots), spot-gcp-12241402-f0acf209 busy (2 slots), spot-gcp-12252317-e54366a9 busy (2 slots)';
    // source: #63689 — replay the recorded dispatch wait through the real verdict entry point.
    const policy = { lateMs: 10 * 60_000, settleMs: 30 * 60_000, restMs: 30 * 60_000, windowMs: 120 * 60_000, idsMax: 100, repairsMax: 2 };
    const result = lookAtVerdicts([job], { waiting: [{ key: job.key, kind: job.kind, why }], left: 0 }, [], null, policy, new Date(start + 20 * 60_000));
    ctx.recorder.event('verdict.recorded-busy-workers', { why, row: result.row, steps: result.steps });
    assert.equal(result.row.held?.['no lane room'], 1);
    assert.equal(result.row.held?.[why], undefined);
    assert.equal(result.steps[0]?.code, 'no lane room');
    assert.equal(result.steps[0]?.way, 'gate-room-request');
    // Exercise the shipped supervisor separately with an external zero-room boundary.
    const root = join(ctx.universeRoot, 'supervisor');
    const previousState = process.env.ELANOUS_STATE_DIR, previousLedger = process.env.RESOURCE_FACTS_LEDGER;
    process.env.ELANOUS_STATE_DIR = root;
    process.env.RESOURCE_FACTS_LEDGER = join(root, 'resources.jsonl');
    try {
      const desk = liveDeskStore(root);
      submit(desk, loadJobKinds(), { kind: 'pregate-light', by: 'sim', params: { pr: '2', head: 'b'.repeat(40) } }, start);
      const registry = openTriggerRegistry(root);
      try { registerTrigger(registry, readTriggerDecl('graphs/triggers/host-readiness.yaml', process.cwd()), { now: new Date(start) }); } finally { registry.close(); }
      const said: string[] = [];
      const tick = gateDeskScaleWith({ tellServers: (body, key) => { said.push(`${key} | ${body}`); return true; }, mailbox: () => ({}), pregateKpi: () => pregateKpiRow([], [], start), boundary: { room: () => [], laneCap: () => null, launch: () => { throw new Error('no host available'); } } });
      // source: #63689 — successive observations let capacity remedies precede escalation.
      const run = async (minute: number) => (await tick({ stateRoot: root, nowMs: start + minute * 60_000 })).summary as any;
      await run(0); await run(20); await run(50);
      const escalation = await run(80);
      const repeat = await run(81);
      ctx.recorder.event('verdict.supervisor', { escalation: escalation.verdict, repeat: repeat.verdict, said, failures: failures(root) });
      assert.equal(escalation.verdict.steps[0]?.code, 'no lane room');
      assert.equal(escalation.verdict.results[0]?.way, 'repair');
      assert.equal(escalation.verdict.results[0]?.ok, true);
      assert.equal(said.length, 1);
      assert.equal(said[0], 'checks-wait-for-a-server:2026-12-23T12:00 | 1 checks wait for a server since 2026-12-23T12:00Z (80 min): no room hosts');
      assert.equal(failures(root).length, 0);
    } finally {
      if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previousState;
      if (previousLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = previousLedger;
    }
    return { ok: true };
  },
}];
