import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rig } from '../../ux-sim/sim-world/fleet/spot-edge-conductor.js';
import { loadSpotCheckpointPolicy } from '../../worker/spot-checkpoint.js';
import { acknowledgeRunReports, writeRunReport, type RunReport } from '../../worker/run-report-outbox.js';
import { nodePull, readCheckpointState } from './graph-nodes.js';

test('node pull persists before ack and retries an untaken ending', () => {
  const root = mkdtempSync(join(tmpdir(), 'ending-node-'));
  try {
    const server = join(root, 'server');
    const run = writeRunReport(server, { endingId: 'batch/goal#1', source: 'run', phase: 'end', status: 'done' });
    const batch = writeRunReport(server, { endingId: 'batch/goal#1', source: 'batch', phase: 'end', status: 'done' });
    let offered: RunReport[] = [run], replies = 0, unavailable = true;
    const r = rig(join(root, 'hq'), 'goal', () => false, {
      fetchCheckpoints: () => ({ ok: true, refs: [], reports: offered }),
      acknowledgeEndingReports: (_host, reports) => {
        const persisted = JSON.parse(readFileSync(join(root, 'hq', 'checkpoints.json'), 'utf8'));
        expect(persisted.endings[0].events[0].endingId).toBe('batch/goal#1');
        replies++;
        if (unavailable) return false;
        acknowledgeRunReports(server, reports);
        return true;
      },
    }, loadSpotCheckpointPolicy('graphs/policies/spot-checkpoint.yaml'));
    const ledger = JSON.parse(readFileSync(join(r.dir, 'ledger.json'), 'utf8'));
    ledger.batches.batch = { id: 'batch', host: 'server', state: 'placed', ship: true, goals: ['goal'], at: '2026-12-27T00:00:00Z' };
    ledger.goals.goal = { ...ledger.goals.goal, status: 'placed', host: 'server', batch: 'batch' };
    writeFileSync(join(r.dir, 'ledger.json'), JSON.stringify(ledger));
    nodePull(r.d(new Date('2026-12-27T00:00:00Z')));
    expect(existsSync(join(server, 'spot', 'outbox', `${run.eventId}.json`))).toBe(true);
    expect(existsSync(join(server, 'spot', 'outbox', `${batch.eventId}.json`))).toBe(true);
    unavailable = false;
    offered = [run, batch];
    nodePull(r.d(new Date('2026-12-27T00:05:00Z')));
    expect(existsSync(join(server, 'spot', 'outbox', `${batch.eventId}.json`))).toBe(false);
    expect(existsSync(join(server, 'spot', 'outbox', `${run.eventId}.json`))).toBe(false);
    nodePull(r.d(new Date('2026-12-27T00:10:00Z')));
    const rows = readCheckpointState(r.d(new Date())).endings!;
    expect(replies).toBe(3);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.events).toHaveLength(2);
    expect(rows[0]!.seenBy.slice().sort()).toEqual(['hq', 'run', 'runner']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
