import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { simWorldScenarios as cohort } from '../ops/immune-other-failure-classify.js';
import { simWorldScenarios as recovery } from './IMMUNE-FU-RECOVERY-AUTOCLOSE-ON-LAND.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IMMUNE-CLASSIFICATION-LIFECYCLE',
  title: 'Classified failure follows one repair to closure',
  async run(ctx) {
    try {
      const result = await cohort[0]!.run(ctx);
      if (!result.ok) return simWorldFailure('Classification cohort failed', JSON.stringify(result));
      const cell = await recovery[0]!.run(ctx);
      if (!cell.ok) return simWorldFailure('Recovery cell lifecycle failed', JSON.stringify(cell));
      const root = join(ctx.universeRoot, 'lifecycle');
      const now = Date.parse('2026-12-21T00:00:00Z');
      const report = { kind: 'other', ref: 'synthetic-target', handoff: 'cell-supply', goalId: 'FU-SYNTHETIC-CLASSIFY' } as const;
      const first = await submitFailure('write failed: ENOSPC', report, root, now);
      const repeat = await submitFailure('write failed: ENOSPC', report, root, now + 1);
      assert.equal(first.kind, 'disk');
      assert.equal(first.id, repeat.id);
      let rows = failures(root);
      assert.equal(rows.length, 1);
      assert.equal(rows[0]!.count, 2);
      assert.equal(rows[0]!.handoffAttempt, 1);
      assert.equal(rows[0]!.cell, undefined);
      const store = openMsgStore(join(root, 'msg/messages.db'));
      try {
        const firstCard = store.findByProvenanceKey(`failure:${first.id}:handoff:1`);
        assert.ok(firstCard);
        assert.ok(firstCard.refs?.includes(`failure:${first.id}`));
        const delay = opsNumber('failure-inbox.yaml#failure_structural_min', root) * 60000;
        await sweepFailures(root, now + delay + 2);
        rows = failures(root);
        assert.equal(rows[0]!.handoffAttempt, 2);
        const retry = store.findByProvenanceKey(`failure:${first.id}:handoff:2`);
        assert.ok(retry);
        assert.ok(retry.refs?.includes(`failure:${first.id}`));
        const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
        writeJsonAtomic(join(dir, 'ledger.json'), { goals: { [report.goalId]: { pr: 17, status: 'done' } } });
        writeJsonAtomic(join(root, 'land-graph/cell-link-state.json'), { done: { '17': true } });
        writeJsonAtomic(join(root, 'loop-agents/judge-butler/pr-facts.json'), {});
        await sweepFailures(root, now + delay + 3);
        rows = failures(root);
        assert.equal(rows.length, 1);
        assert.equal(rows[0]!.id, first.id);
        assert.equal(rows[0]!.status, 'closed');
        assert.equal(rows[0]!.proof, 'PR merged #17');
        assert.equal(store.explicitAck(firstCard.to, firstCard.id), 'done');
        assert.equal(store.explicitAck(retry.to, retry.id), 'done');
        ctx.recorder.event('immune.classification-lifecycle', { id: first.id, kind: rows[0]!.kind, count: rows[0]!.count, status: rows[0]!.status });
      } finally { store.close(); }
      return { ok: true };
    } catch (error) {
      return simWorldFailure('Classification lifecycle failed', String(error));
    }
  },
}];
