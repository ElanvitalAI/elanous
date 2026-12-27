import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ledgerPath, loadFleetConductorPolicy, nodeCheckpoint, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadSpotCheckpointPolicy } from '../../../worker/spot-checkpoint.js';

const at = '2026-12-21T10:00:00.000Z';
function setup(ids: string[]) {
  const root = mkdtempSync(join(tmpdir(), 'harvest-repair-'));
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  const fixture = { attempts: 0 }; // 출처: #49846 · initial ledger fixture, not a retry limit
  const goals = Object.fromEntries(ids.map(id => [id, { id, version: '0.4.24', priority: 'P0', title: id, kind: 'implement', world: 'fleet', done: 'close with evidence', route: 'goal', why: 'test', at, status: 'placed', batch: 'batch', ...fixture, triedHosts: [] } satisfies GoalRow]));
  const ledger: Ledger = { goals, pregates: {}, batches: { batch: { id: 'batch', host: 'spot', goals: ids, at, state: 'placed', account: null, executionPath: 'mission', hostClass: 'local' } } };
  const ports = { hosts: () => [], readBatch: () => null, prView: () => null, crossStatus: () => new Map(), mainSubjectsRead: () => [], boardList: () => [], mail: () => false } as unknown as ConductorPorts;
  const d: ConductorDeps = { dir, now: new Date('2026-12-21T10:12:00.000Z'), ports, policy: loadFleetConductorPolicy(), runId: 'scene', checkpoint: loadSpotCheckpointPolicy('graphs/policies/spot-checkpoint.yaml') };
  const save = () => writeFileSync(ledgerPath(d), JSON.stringify(ledger));
  const events = () => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s));
  return { root, ledger, d, save, events };
}

test('checkpoint tick records every lost mission goal and harvest event', () => {
  const w = setup(['ONE', 'TWO']);
  try {
    w.d.ports.fetchCheckpoints = () => ({ ok: true, refs: [] });
    w.d.ports.drain = () => ({ signal: 'interrupt', at: Date.parse(at), time: '2026-12-21T10:01:00.000Z' } as any);
    w.d.ports.machineEnded = () => true;
    w.save(); nodeCheckpoint(w.d, 'spot');
    const b = readLedger(w.d).batches.batch!;
    expect(b.state).toBe('lost');
    expect(b.outcomes?.map(x => [x.goal, x.class, x.reason, x.wallMin, x.peakRssMb])).toEqual([
      ['ONE', 'lost', 'host lost before envelope collection', 12, null], ['TWO', 'lost', 'host lost before envelope collection', 12, null],
    ]);
    expect(w.events().find(e => e.kind === 'batch-harvested')?.outcomes).toEqual(b.outcomes);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('placement does not close repair, main-red, or external on old main subjects', () => {
  const w = setup(['REPAIR-X', 'MAINRED-X', 'EXTERNAL-X', 'FEATURE-X']);
  try {
    w.ledger.batches = {};
    for (const g of Object.values(w.ledger.goals)) { g.status = 'verified'; delete g.batch; }
    w.ledger.goals['REPAIR-X']!.kind = 'repair';
    w.ledger.goals['MAINRED-X']!.kind = 'main-red';
    w.ledger.goals['EXTERNAL-X']!.external = true;
    w.d.ports.mainSubjectsRead = () => ['old REPAIR-X (#1)', 'old MAINRED-X (#2)', 'old EXTERNAL-X (#3)', 'old FEATURE-X (#4)'];
    w.d.ports.findEvidence = () => ({ files: ['src/example.ts'] });
    w.save(); nodePlace(w.d);
    const g = readLedger(w.d).goals;
    expect([g['REPAIR-X']!.status, g['MAINRED-X']!.status, g['EXTERNAL-X']!.status]).toEqual(['verified', 'verified', 'verified']);
    expect(g['FEATURE-X']!.status).toBe('done');
    expect(w.events().filter(e => e.kind === 'skip-already-verified').map(e => e.goal)).toEqual(['FEATURE-X']);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});
