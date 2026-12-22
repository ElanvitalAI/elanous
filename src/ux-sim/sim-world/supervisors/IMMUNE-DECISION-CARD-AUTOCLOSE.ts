import assert from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { autoResolveSweep, checkReadbacks, raise, readback, readIncidents, resolve, tick } from '../../../kit/incident/index.js';
import { liveIncidentIo } from '../../../kit/incident/live.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IMMUNE-DECISION-CARD-AUTOCLOSE',
  title: 'Verified recovery withdraws only its own escalation card',
  async run(ctx) {
    for (const recovery of ['readback', 'explicit']) {
      const stateRoot = mkdtempSync(join(ctx.universeRoot, `immune-card-${ctx.seed}-`));
      try {
        const ledger = new DecisionLedger({ stateDir: stateRoot, resolveVersion: () => ({ released: null, dev: null, codename: null }) });
        const card = (ref: string) => ledger.raiseOnce({
          title: 'Repair overdue', category: 'scope', raisedBy: { agent: 'incident-kit' }, refs: [ref],
          scqa: { s: 'Repair requested', c: 'No response' },
          options: [{ key: 'a', label: 'Reassign', consequence: 'Change owner' }, { key: 'b', label: 'Wait', consequence: 'Keep owner' }],
          recommendation: { skipped: true, reason: 'Owner unavailable' },
        }, ref);
        // Each tick gets fresh live fact readers. Only mail transport and the CLI subprocess are replaced.
        const world = () => ({ ...liveIncidentIo(stateRoot, () => true, {
          intake: false, card: n => { card(n.dedupeKey); },
        })!, fanout: undefined });
        const io = world();
        const start = new Date(Date.parse('2026-12-20T00:00:00Z') + ctx.seed);
        const action = { action: 'repair', target: 'customer-refund', owner: 'worker', by: 'detector' };
        let rb = readback(io, { ...action, ref: 'failure' }, start)!;
        for (let attempt = 0; attempt < io.policy.readback.retry; attempt++)
          rb = checkReadbacks(io, new Date(rb.deadlineAt), () => false).retry[0]!;
        const failedAt = new Date(rb.deadlineAt);
        assert.equal(checkReadbacks(io, failedAt, () => false).incidents[0]?.outcome, 'opened');
        const key = 'readback:' + rb.id;
        assert.equal(raise(io, { key, owner: action.owner, by: action.by, detail: 'Still failing' }, failedAt).outcome, 'merged');
        const current = () => readIncidents(io)[0]!;
        assert.equal((readIncidents(io)).length, 1);
        assert.equal((tick(world(), new Date(current().meta.deadlineAt)).climbed).length, 1);
        assert.notEqual(current().meta.holder, action.owner);
        const due = new Date(current().meta.deadlineAt);
        assert.equal((tick(world(), due).carded).length, 1);
        const [open] = ledger.list({ status: 'open' });
        const other = card(open!.refs![0]!.replace(current().detectedAt, start.toISOString()));
        assert.deepEqual(autoResolveSweep(world(), due).resolved, []);
        assert.equal(ledger.show(open!.id).status, 'open');

        if (recovery === 'readback') {
          readback(io, { ...action, ref: 'landed' }, due);
          assert.equal((checkReadbacks(io, due, r => r.ref === 'landed').met).length, 1);
          assert.equal((autoResolveSweep(world(), due, { dryRun: true }).resolved).length, 1);
          assert.equal(ledger.show(open!.id).status, 'open');
          assert.deepEqual(tick(world(), due).autoResolved, [key]);
        } else {
          assert.equal(resolve(io, key, { by: action.owner, why: 'Repair verified after landing' }, due)?.state, 'resolved');
        }
        assert.equal(current().state, 'resolved');
        assert.equal(ledger.show(open!.id).status, 'withdrawn');
        tick(world(), due);
        assert.equal((ledger.show(open!.id).history.filter(e => e.type === 'withdrawn')).length, 1);
        assert.deepEqual(ledger.list({ status: 'open' }).map(e => e.id), [other.id]);
      } finally {
        rmSync(stateRoot, { recursive: true, force: true });
      }
    }
    return { ok: true };
  },
}];
