import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { simWorldScenarios as memoryScenes } from './immune-memory-llm-zero-reinject-v2.js';
import { simWorldScenarios as tregScenes } from './immune-treg-overtreat-guard-live.js';
import { simWorldScenarios as chaosScenes } from './immune-chaos-army-shared-id.js';
import { closeFailure, failures, recordHealResult, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

// No process lifecycle changes: setsid, double-fork, sync-busy, reaper, Windows and inherited-fd are N/A.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IMMUNE-ESCALATION-FIELD-FIRST',
  title: 'Unresolved field failures climb to coordinators, OP and irreversible-only CEO',
  async run(ctx) {
    const root = ctx.universeRoot;
    for (const scene of [memoryScenes.find(s => s.id === 'GOAL-IMMUNE-MEMORY-LLM-ZERO-REINJECT-V3-PROOF')!, tregScenes[0]!, chaosScenes[0]!]) {
      const universeRoot = join(root, scene.id);
      mkdirSync(universeRoot, { recursive: true });
      const outcome = await scene.run({ ...ctx, universeRoot });
      if (!outcome.ok) return outcome;
    }
    const start = Date.UTC(2026, 11, 21), minute = 60_000;
    // Pinned shipped policy: 15 minutes per rung. These are synthetic incidents at the live intake.
    const host = await submitFailure('Synthetic unresolved capacity', { kind: 'host', ref: 'synthetic-worker' }, root, start);
    const irreversible = await submitFailure('Synthetic irreversible action required',
      { kind: 'disk', irreversible: true }, root, start);
    const supplyRef = 'supply-refill';
    const supply = await submitFailure('Synthetic unresolved supply', { kind: 'loop', ref: supplyRef }, root, start);
    const row = (id: string) => failures(root).find(r => r.id === id)!;
    await sweepFailures(root, start);
    assert.deepEqual(failures(root).map(r => r.owner), ['HEAL', 'HEAL', 'SUPPLY']);
    await sweepFailures(root, start + 15 * minute - 1);
    assert.ok(failures(root).every(r => r.escalationStep === undefined));
    await sweepFailures(root, start + 15 * minute);
    assert.deepEqual(failures(root).map(r => [r.escalationStep, r.escalationTo]),
      [[1, 'GUARDIAN'], [1, 'GUARDIAN'], [1, 'COS']]);
    // Repeated reports and repeated sweeps cannot reset the timer or duplicate the rung.
    await submitFailure('Synthetic unresolved capacity', { kind: 'host', ref: 'synthetic-worker' }, root, start + 16 * minute);
    await sweepFailures(root, start + 16 * minute);
    assert.equal(row(host.id).count, 2);
    assert.equal(row(host.id).escalated, start + 15 * minute);
    // A failed real HEAL result stays unresolved and goes from guardian to OP.
    assert.equal(recordHealResult(root, host.id, start + 16 * minute, undefined, 'Synthetic treatment failed', 2), false);
    assert.equal(row(host.id).error, 'Synthetic treatment failed');
    const supplyReceipt = join(root, 'synthetic-supply-receipt.json');
    writeFileSync(supplyReceipt, JSON.stringify({
      graphId: supplyRef,
      status: 'done',
      dryRun: false,
      runId: 'synthetic-supply-run',
      startedAt: new Date(start + minute).toISOString(),
      finishedAt: new Date(start + 2 * minute).toISOString(),
    }));
    await closeFailure(supply.id, 'test green ' + supplyReceipt, root, start + 16 * minute);
    await sweepFailures(root, start + 30 * minute - 1);
    assert.equal(row(host.id).escalationStep, 1);
    await sweepFailures(root, start + 30 * minute);
    assert.equal(row(host.id).escalationTo, 'OP');
    assert.equal(row(irreversible.id).escalationTo, 'OP');
    await sweepFailures(root, start + 45 * minute);
    await sweepFailures(root, start + 120 * minute);
    assert.equal(row(host.id).escalationStep, 2); // reversible failures stop at OP even when old
    assert.equal(row(irreversible.id).escalationTo, 'CEO');
    assert.equal(row(irreversible.id).escalationStep, 3);
    assert.equal(row(supply.id).escalationStep, 1); // closure stops the ladder
    ctx.recorder.event('immune.escalation', { first: 'GUARDIAN', failedTreatmentNext: row(host.id).escalationTo,
      reversibleStep: row(host.id).escalationStep, irreversibleNext: row(irreversible.id).escalationTo });
    assert.ok(failures(root).every(r => !r.cell)); // HEAL / BRD handoffs never become software repairs
    const store = openMsgStore(join(root, 'msg', 'messages.db'));
    try {
      for (const [to, count] of [['GUARDIAN', 2], ['COS', 1], ['OP', 2], ['CEO', 1]] as const) {
        const messages = store.list(to, 0, 100, { includeAcked: true }).filter(m => m.body.startsWith('Escalate-'));
        assert.equal(messages.length, count, to + ' receives each escalation once');
      }
    } finally { store.close(); }
    return { ok: true };
  },
}];
