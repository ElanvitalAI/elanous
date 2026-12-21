import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { autoResolveSweep, checkReadbacks, raise, readback, readIncidents, resolve, tick } from '../../../kit/incident/index.js';
import { liveIncidentIo } from '../../../kit/incident/live.js';

test('IMMUNE-DECISION-CARD-AUTOCLOSE: only confirmed recovery withdraws the escalation once', () => {
  for (const recovery of ['readback', 'explicit']) {
    const stateRoot = mkdtempSync(join(tmpdir(), 'immune-card-'));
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
      const start = new Date('2026-12-20T00:00:00Z');
      const action = { action: 'repair', target: 'follow-up', owner: 'worker', by: 'detector' };
      let rb = readback(io, { ...action, ref: 'failure' }, start)!;
      for (let attempt = 0; attempt < io.policy.readback.retry; attempt++)
        rb = checkReadbacks(io, new Date(rb.deadlineAt), () => false).retry[0]!;
      const failedAt = new Date(rb.deadlineAt);
      expect(checkReadbacks(io, failedAt, () => false).incidents[0]?.outcome).toBe('opened');
      const key = 'readback:' + rb.id;
      expect(raise(io, { key, owner: action.owner, by: action.by, detail: 'Still failing' }, failedAt).outcome).toBe('merged');
      const current = () => readIncidents(io)[0]!;
      expect(readIncidents(io)).toHaveLength(1);
      expect(tick(world(), new Date(current().meta.deadlineAt)).climbed).toHaveLength(1);
      expect(current().meta.holder).not.toBe(action.owner);
      const due = new Date(current().meta.deadlineAt);
      expect(tick(world(), due).carded).toHaveLength(1);
      const [open] = ledger.list({ status: 'open' });
      const other = card(open!.refs![0]!.replace(current().detectedAt, start.toISOString()));
      expect(autoResolveSweep(world(), due).resolved).toEqual([]);
      expect(ledger.show(open!.id).status).toBe('open');

      if (recovery === 'readback') {
        readback(io, { ...action, ref: 'landed' }, due);
        expect(checkReadbacks(io, due, r => r.ref === 'landed').met).toHaveLength(1);
        expect(autoResolveSweep(world(), due, { dryRun: true }).resolved).toHaveLength(1);
        expect(ledger.show(open!.id).status).toBe('open');
        expect(tick(world(), due).autoResolved).toEqual([key]);
      } else {
        expect(resolve(io, key, { by: action.owner, why: 'Repair verified after landing' }, due)?.state).toBe('resolved');
      }
      expect(current().state).toBe('resolved');
      expect(ledger.show(open!.id).status).toBe('withdrawn');
      tick(world(), due);
      expect(ledger.show(open!.id).history.filter(e => e.type === 'withdrawn')).toHaveLength(1);
      expect(ledger.list({ status: 'open' }).map(e => e.id)).toEqual([other.id]);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }
});
