import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { simWorldScenarios as healScenarios } from './GOAL-HEAL-LOOP-BODY-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IMMUNE-B-UMBRELLA-0424-PROOF',
  title: 'Existing immune doors retain incident ownership and verify repair',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'umbrella-intake');
    mkdirSync(root, { recursive: true });
    const now = Date.parse('2026-12-21T12:00:00Z');
    const infra = await submitFailure('Synthetic capability unavailable',
      { kind: 'disk', ref: 'synthetic-capability', by: 'WATCH' }, root, now);
    const repeat = await submitFailure('Synthetic capability unavailable',
      { kind: 'disk', ref: 'synthetic-capability', by: 'WATCH' }, root, now);
    assert.equal(repeat.id, infra.id);
    assert.equal(repeat.count, 2);
    const supply = await submitFailure('Synthetic supply refill required',
      { kind: 'loop', ref: 'supply-refill', by: 'DSP' }, root, now);
    const helpers = { brain: async () => { throw new Error('Infrastructure must bypass structural triage'); },
      register: () => { throw new Error('Infrastructure must not create a repair cell'); } };
    await sweepFailures(root, now, helpers);
    await sweepFailures(root, now, helpers);
    const rows = failures(root);
    assert.equal(rows.find(row => row.id === infra.id)?.owner, 'HEAL');
    assert.equal(rows.find(row => row.id === supply.id)?.owner, 'SUPPLY');
    assert(rows.every(row => row.status === 'routed' && row.closed === undefined && !row.cell));
    const mail = openMsgStore(join(root, 'msg/messages.db'));
    try {
      assert.equal(mail.list('HEAL', 0, 100).length, 1);
      assert.equal(mail.list('BRD', 0, 100).length, 1);
      assert.equal(mail.list('GUARDIAN', 0, 100).length, 0);
    } finally { mail.close(); }
    ctx.recorder.event('immune.umbrella.routing', { infra: infra.id, supply: supply.id, owners: rows.map(row => row.owner) });
    // Reuse the existing real HEAL entry-point replay, including repair failure.
    const heal = await healScenarios[0]!.run(ctx);
    assert.deepEqual(heal, { ok: true });
    ctx.recorder.event('immune.umbrella.repair-verified', { ok: heal.ok });
    return { ok: true };
  },
}];
