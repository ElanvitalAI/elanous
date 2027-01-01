// FLEET-SAME-FAILURE-ONE-CASE — the real fleet harvest handoff makes one inbox case.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failures, promoteRepeatFailures, recordFleetOutcome } from '../../../kit/failure-inbox/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

const now = Date.parse('2026-12-27T12:00:00Z');
const reason = 'other\nnetwork timeout on the last line';

function feed(root: string, count: number, total: number, hoursLost = 0, variant = reason, sourcePrefix = 'harvest', stage = 'S7', bodyKind = 'child-harness') {
  for (let i = 0; i < count; i++) recordFleetOutcome(variant, {
    kind: 'other', ref: 'fleet:outcome', by: 'fleet-conductor',
    signature: `fleet:${variant.split(/\r?\n/).at(-1)}:${stage}:${bodyKind}`,
    evidence: `harvest-${i % 139} server-${i % 32} body-${i}`,
    fleetTotal: total, hoursLost, fleetServer: `server-${i % 32}`,
    fleetHarvest: `harvest-${i % 139}`, fleetStage: 'S7', fleetBodyKind: 'child-harness',
  }, root, now, `${sourcePrefix}-${i % 139}/server-${i % 32}/goal-${i}`);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-SAME-FAILURE-ONE-CASE', title: 'Many equal fleet failures are one mass failure-inbox case',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'failure-inbox-'));
    feed(root, 229, 458);
    const rows = failures(root);
    assert.equal(rows.length, 1, JSON.stringify(rows));
    assert.equal(rows[0]?.count, 229, JSON.stringify(rows[0]));
    assert.equal(rows[0]?.mass, 'count', JSON.stringify(rows[0]));
    assert.equal(rows[0]?.status, 'mass', JSON.stringify(rows[0]));
    if (rows[0]?.status !== 'mass') return { ok: false, diff: JSON.stringify(rows[0]), reason: 'case status was not mass' };
    const store = openMsgStore(join(root, 'msg', 'messages.db'));
    const letters = store.listByRecipient('RUN-DOCTOR', 0, 100, { includeAcked: true });
    assert.equal(letters.length, 1);
    store.close();
    const cells: string[] = [];
    assert.deepEqual(promoteRepeatFailures(root, now, () => cells.push('structural')), ['FAIL-STRUCT-' + rows[0]!.id]);
    assert.deepEqual(cells, ['structural']);

    const unlike = mkdtempSync(join(ctx.universeRoot, 'unlike-'));
    feed(unlike, 3, 100, 0, 'other\nnetwork timeout on the last line', 'unlike-a');
    feed(unlike, 3, 100, 0, 'other\ndisk quota on the last line', 'unlike-b');
    feed(unlike, 3, 100, 0, 'other\nnetwork timeout on the last line', 'unlike-c', 'S8');
    const unlikeRows = failures(unlike);
    assert.equal(unlikeRows.length, 3, JSON.stringify(unlikeRows));
    assert.equal(new Set(unlikeRows.map(row => row.signature)).size, 3);
    const empty = mkdtempSync(join(ctx.universeRoot, 'empty-'));
    feed(empty, 2, 100, 0, ' \nempty-body tail', 'empty');
    assert.equal(failures(empty).length, 1);

    const byShare = mkdtempSync(join(ctx.universeRoot, 'share-'));
    feed(byShare, 5, 10, 0, reason, 'share');
    assert.equal(failures(byShare)[0]?.mass, 'share');
    const few = mkdtempSync(join(ctx.universeRoot, 'few-'));
    feed(few, 1, 1, 0, reason, 'few');
    assert.equal(failures(few)[0]?.mass, undefined, 'one failed goal of one must be tried again, not held as a mass failure');
    const byHours = mkdtempSync(join(ctx.universeRoot, 'hours-'));
    feed(byHours, 1, 10, 24, reason, 'hours');
    assert.equal(failures(byHours)[0]?.mass, 'hours-lost');

    ctx.recorder.event('fleet.failure-case', { count: 229, servers: 32, harvests: 139, letters: 1, structuralCells: 1, status: 'mass' });
    return { ok: true };
  },
}];
