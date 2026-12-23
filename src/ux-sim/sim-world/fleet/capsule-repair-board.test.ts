import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ledgerPath, loadFleetConductorPolicy, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';

for (const source of ['board', 'subject'] as const) test(`placement: ${source} completion belongs only to the board goal`, () => {
  const root = mkdtempSync(join(tmpdir(), 'board-goals-'));
  try {
    const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
    const ids = ['LAND-REPAIR-123', 'MAIN-RED-X', 'EXTERNAL-X', 'FEATURE-X'];
    const goals = Object.fromEntries(ids.map((id, i) => [id, { id, version: '0.4.24', priority: 'P0', title: id, kind: ['land-repair', 'main-red', 'implement', 'implement'][i]!, ...(i === 2 ? { external: true as const } : {}), world: 'fleet', done: 'test', route: 'goal', why: 'test', at: '2026-12-21T10:00:00.000Z', status: 'verified', attempts: 0, triedHosts: [] } satisfies GoalRow]));
    const ledger: Ledger = { goals, pregates: {}, batches: {} };
    const ports = { hosts: () => [], readBatch: () => null, prView: () => null, crossStatus: () => new Map(source === 'board' ? ids.map(id => [id, 'verified']) : []), mainSubjectsRead: () => source === 'subject' ? ids.map(id => `old ${id} (#1234)`) : [], boardList: () => [], mail: () => false } as unknown as ConductorPorts;
    const d: ConductorDeps = { dir, now: new Date('2026-12-21T10:12:00.000Z'), ports, policy: loadFleetConductorPolicy(), runId: 'scene' };
    writeFileSync(ledgerPath(d), JSON.stringify(ledger)); nodePlace(d);
    const result = readLedger(d).goals;
    expect(ids.slice(0, 3).map(id => result[id]!.status)).toEqual(['verified', 'verified', 'verified']);
    expect(result['FEATURE-X']!.status).toBe('done');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
