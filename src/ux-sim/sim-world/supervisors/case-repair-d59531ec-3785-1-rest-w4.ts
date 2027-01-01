// Partial proof: two held-PR SLA misses retain a single failure kind across PR numbers.
// The original case's repair and expected behavior have not been identified; this is not its mutation proof.
// Two held-PR notices enter through the incident delivery door; COS must group their overdue work by incident kind.
// Partial proof: two held-PR SLA misses retain a single failure kind across PR numbers.
// The original case's repair and expected behavior have not been identified; this is not its mutation proof.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { liveIncidentIo, postIncidentMail } from '../../../kit/incident/live.js';
import { readIntake, recordIntake } from '../../../kit/cos-capacity/live.js';
import { runCapacitySupervisor } from '../../../kit/cos-capacity/supervisor.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-D59531EC-3785-1-REST-W4',
  title: 'Held PR owner SLA groups distinct PR numbers and routes incident delivery',
  async run(ctx) {
    {
      const root = join(ctx.universeRoot, 'held-pr-sla');
      const at = Date.parse('2026-12-23T00:00:00Z');
      for (const pr of [101, 102]) {
        const row = recordIntake(root, { id: `held-${pr}`, at, source: 'incident', sender: 'LAND-GRAPH',
          kind: `pr-${pr}-held`, incident_key: `pr-${pr}-held`, stage: 'lands_per_hour', body: 'PR is held' });
        assert.equal(row?.decision, 'direct');
        assert.equal(row?.owner, 'TRAIN-MANAGER');
        assert.ok(row?.due !== undefined);
      }
      const result = runCapacitySupervisor(root, 'card', at + 24 * 60 * 60_000);
      const rows = failures(root).filter(row => row.by === 'COS');
      assert.equal(result.cards, 2);
      assert.deepEqual(rows.map(row => [row.ref, row.count]), [['owner-sla:TRAIN-MANAGER:pr-held', 2]]);
      assert.equal(runCapacitySupervisor(root, 'card', at + 24 * 60 * 60_000).cards, 0);
      ctx.recorder.event('held-pr-sla', { cards: result.cards, failures: rows.map(row => [row.ref, row.count]) });
    }
    mkdirSync(ctx.universeRoot, { recursive: true });
    const root = mkdtempSync(join(ctx.universeRoot, 'held-sla-'));
    const store = new MsgStore(join(root, 'msg', 'messages.db'));
    try {
      const now = Date.UTC(2026, 11, 28, 10);
      const io = liveIncidentIo(root, (key, to, body, meta) => postIncidentMail(store, { key, from: 'LAND-GRAPH', to, body, ...(meta ? { meta } : {}) }), { now: () => new Date(now) });
      if (!io?.notify) throw new Error('Incident policy unavailable');
      for (const n of [600, 601]) io.notify({ kind: 'mail', to: 'OP', role: 'owner', key: `pr-${n}-held`, body: 'PR held', dedupeKey: `held-${n}`, mailKind: 'request', actionRequired: true, threadRef: `incident:pr-${n}-held` });
      const rows = readIntake(root);
      const before = runCapacitySupervisor(root, 'card', now + 15 * 60_000 - 1);
      const due = runCapacitySupervisor(root, 'card', now + 15 * 60_000);
      const again = runCapacitySupervisor(root, 'card', now + 15 * 60_000);
      const found = failures(root).filter(f => f.by === 'COS').map(f => [f.ref, f.count]);
      const actual = { rows: rows.map(r => [r.decision, r.owner, r.due]), before: before.cards, due: due.cards, again: again.cards, found, op: store.list('OP').length, owner: store.list('TRAIN-MANAGER').length };
      ctx.recorder.event('held-owner-sla', actual);
      const expected = { rows: [['direct', 'TRAIN-MANAGER', now + 900_000], ['direct', 'TRAIN-MANAGER', now + 900_000]], before: 0, due: 2, again: 0, found: [['owner-sla:TRAIN-MANAGER:pr-held', 2]], op: 0, owner: 4 };
      return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: 'held PR owner-SLA delivery or repair grouping regressed', diff: JSON.stringify({ actual, expected }) };
    } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
  },
}, {
  id: 'CASE-REPAIR-D59531EC-3785-1-REST-W4',
  title: 'Held PR owner SLA groups distinct PR numbers',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'held-pr-sla');
    const at = Date.parse('2026-12-23T00:00:00Z');
    for (const pr of [101, 102]) {
      const row = recordIntake(root, { id: `held-${pr}`, at, source: 'incident', sender: 'LAND-GRAPH',
        kind: `pr-${pr}-held`, incident_key: `pr-${pr}-held`, stage: 'lands_per_hour', body: 'PR is held' });
      assert.equal(row?.decision, 'direct');
      assert.equal(row?.owner, 'TRAIN-MANAGER');
      assert.ok(row?.due !== undefined);
    }
    const result = runCapacitySupervisor(root, 'card', at + 24 * 60 * 60_000);
    const rows = failures(root).filter(row => row.by === 'COS');
    assert.equal(result.cards, 2);
    assert.deepEqual(rows.map(row => [row.ref, row.count]), [['owner-sla:TRAIN-MANAGER:pr-held', 2]]);
    assert.equal(runCapacitySupervisor(root, 'card', at + 24 * 60 * 60_000).cards, 0);
    ctx.recorder.event('held-pr-sla', { cards: result.cards, failures: rows.map(row => [row.ref, row.count]) });
    return { ok: true };
  },
}];
