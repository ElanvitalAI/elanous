import assert from 'node:assert/strict';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as backlogScenarios } from './GREEN-IMMUNE-FU-RECOVERY-BACKLOG-SWEEP.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-IMMUNE-FU-RECOVERY-BACKLOG-SWEEP-LIFECYCLE',
  title: 'A synthetic incident keeps its identity through repair and landing',
  async run(ctx) {
    await backlogScenarios[0]!.run(ctx);
    const root = ctx.universeRoot;
    setElanousConfigDir(root, 'flag');
    try {
      const now = Date.parse('2026-12-24T00:00:00Z');
      const incident = await submitFailure('Synthetic backlog failure with repair detail', { kind: 'loop', ref: 'synthetic-backlog-loop', evidence: 'Synthetic observed failure with actionable detail' }, root, now);
      const id = incident.id;
      const helpers = { brain: async () => 'P0 surgery STRUCTURAL' };
      await sweepFailures(root, now + 1, helpers);
      const row = () => failures(root).find(f => f.id === id)!;
      assert.equal(row().verdict, 'STRUCTURAL');
      const cellId = 'FU-RECOVERY-' + id;
      assert.equal(row().cell, cellId);
      assert.equal(row().goalId, cellId);
      const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
      const ledger = readLedger({ dir });
      const goal = ledger.goals[cellId]!;
      assert.equal(goal.why, 'failure-inbox ' + id);
      assert.equal(listChecklist(goal.version).items.find(item => item.id === cellId)?.status, 'yellow');
      // Wait for an actual escalation card, not just an empty list after closure.
      await sweepFailures(root, now + 16 * 60_000, helpers);
      const boxBefore = openMsgStore(join(root, 'msg/messages.db'));
      try {
        const card = boxBefore.findByProvenanceKey(`failure:${id}:Escalate-1`);
        assert.ok(card, 'the same failure produced an escalation card');
        assert.ok(boxBefore.list(card.to).some(m => m.id === card.id), 'the card is open before landing');
      } finally { boxBefore.close(); }
      const pr = 17;
      goal.pr = pr;
      writeJsonAtomic(join(dir, 'ledger.json'), ledger);
      writeJsonAtomic(join(root, 'land-graph/cell-link-state.json'), { done: { [pr]: true } });
      writeJsonAtomic(join(root, 'loop-agents/judge-butler/pr-facts.json'), {});
      await sweepFailures(root, now + 16 * 60_000 + 1, helpers);
      assert.equal(row().status, 'closed');
      assert.equal(row().proof, 'PR merged #17');
      assert.equal(listChecklist(goal.version).items.find(item => item.id === cellId)?.status, 'done');
      const box = openMsgStore(join(root, 'msg/messages.db'));
      try {
        const card = box.findByProvenanceKey(`failure:${id}:Escalate-1`);
        assert.ok(card);
        assert.ok(!box.list(card.to).some(m => m.id === card.id), 'the same escalation card closes after landing');
      }
      finally { box.close(); }
      ctx.recorder.event('recovery.lifecycle', { id, cellId });
      return { ok: true };
    } finally { resetElanousConfigDir(); }
  },
}];
