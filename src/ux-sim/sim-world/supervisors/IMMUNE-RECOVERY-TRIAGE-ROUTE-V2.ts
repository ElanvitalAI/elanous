import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { failures, submitFailure, sweepFailures, closeFailure, recordHealResult } from '../../../kit/failure-inbox/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IMMUNE-RECOVERY-TRIAGE-ROUTE-V2', title: 'HEAL routes supply, assignment and resource incidents without duplicate repair cells',
  async run({ universeRoot: root, seed }) {
    const now = Date.now(), delay = opsNumber('failure-inbox.yaml#failure_structural_min', root) * 60000;
    const routes = [
      { handoff: 'cell-supply', kind: 'loop', to: 'SUPPLY', address: 'BRD', ref: 'supply-refill' },
      { handoff: 'hand-assignment', kind: 'other', to: 'DISPATCH', address: 'DSP', ref: 'hand-assignment' },
      { handoff: 'resource-lease', kind: 'vm', to: 'GUARDIAN', address: 'GUARDIAN', ref: 'resource-lease' },
    ] as const;
    for (const r of seed % 2 ? routes : [...routes].reverse()) {
      const line = `Synthetic ${r.handoff} failure`;
      const first = await submitFailure(line, { kind: r.kind, ref: r.ref }, root, now);
      const repeat = await submitFailure(line, { kind: r.kind, ref: r.ref, handoff: r.handoff }, root, now + 1);
      assert.equal(first.id, repeat.id);
    }
    await sweepFailures(root, now + 2);
    const store = openMsgStore(join(root, 'msg/messages.db'));
    try {
      for (const r of routes) {
        const row = failures(root).find(f => f.ref === r.ref)!;
        assert.equal(row.kind, r.kind);
        assert.equal(row.owner, r.kind === 'vm' ? 'HEAL' : r.to);
        assert.equal(row.handoffTo, r.to);
        assert.equal(row.count, 2);
        assert.equal(row.cell, undefined);
        const mail = store.findByProvenanceKey(`failure:${row.id}:handoff:1`)!;
        assert.equal(mail.from, 'HEAL');
        assert.equal(store.list(r.address).length, 1);
        assert.equal(mail.to, r.address);
        assert.deepEqual(mail.refs, ['failure:' + row.id]);
      }
      await sweepFailures(root, now + delay);
      assert.ok(failures(root).every(r => r.handoffAttempt === 1));
      await sweepFailures(root, now + delay + 2);
      assert.ok(failures(root).every(r => r.handoffAttempt === 2));
      // HEAL's capability worker cannot close a lease incident just because its VM is ready.
      const vm = failures(root).find(r => r.kind === 'vm')!;
      recordHealResult(root, vm.id, now + delay + 3, 'host ready synthetic', 'ready', vm.count);
      assert.equal(failures(root).find(r => r.id === vm.id)!.closed, undefined);
      // IMMUNE-내부 문서: an unacknowledged attempt 1 moved attempt 2 to the shared fallback body.
      assert.ok(failures(root).every(r => r.handoffTo === 'COS'));
      // The simulated repair lands via the same PR closure route as the linked repair below.
      for (const row of failures(root)) await closeFailure(row.id, 'PR merged #17', root, now + delay + 4);
      for (const r of routes) assert.equal(store.list(r.address).length, 0);
      assert.equal(store.list('COS').length, 0);
      await sweepFailures(root, now + 3 * delay);
      assert.ok(failures(root).every(r => r.status === 'closed' && r.handoffAttempt === 2));
      const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
      assert.equal(Object.keys(readLedger({ dir }).goals).length, 0);
      // The CLI's explicit scope also routes immediately, without expanding the kind vocabulary.
      const explicit = await submitFailure('Synthetic explicit assignment', { kind: 'loop', handoff: 'hand-assignment' }, root, now);
      assert.equal(explicit.handoffTo, 'DISPATCH');
      await closeFailure(explicit.id, 'PR merged #18', root, now + 1);
      // An already-linked repair landing closes the same incident and its handoff card automatically.
      const linked = await submitFailure('Synthetic linked repair', { kind: 'loop', handoff: 'cell-supply',
        goalId: 'FU-SYNTHETIC-HANDOFF' }, root, now);
      writeJsonAtomic(join(dir, 'ledger.json'), { goals: { 'FU-SYNTHETIC-HANDOFF': { id: 'FU-SYNTHETIC-HANDOFF', pr: 17, status: 'done' } } });
      writeJsonAtomic(join(root, 'land-graph/cell-link-state.json'), { done: { '17': true } });
      writeJsonAtomic(join(root, 'loop-agents/judge-butler/pr-facts.json'), {});
      await sweepFailures(root, now + 1);
      assert.equal(failures(root).find(r => r.id === linked.id)!.proof, 'PR merged #17');
      assert.equal(store.list('BRD').length, 0);
      assert.deepEqual(Object.keys(readLedger({ dir }).goals), ['FU-SYNTHETIC-HANDOFF']);
      for (const kind of ['host', 'disk', 'vm', 'spot', 'brain-login'] as const)
        await submitFailure('Synthetic capability restore', { kind, ref: 'synthetic-capability' }, root, now);
      await sweepFailures(root, now + 2);
      assert.ok(failures(root).filter(r => r.ref === 'synthetic-capability').every(r => r.owner === 'HEAL' && !r.handoffTo));
    } finally { store.close(); }
    return { ok: true };
  },
}];
