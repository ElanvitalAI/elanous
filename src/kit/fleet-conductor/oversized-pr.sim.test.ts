import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts, type Ledger } from './graph-nodes.js';

for (const executionPath of ['mission', 'capsule'] as const) test(`${executionPath}: harvest rejects an oversized PR without counting success; the cap itself is accepted`, () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-oversized-'));
  try {
    const dir = join(root, 'fleet-conductor'); mkdirSync(dir);
    const now = new Date('2026-12-07T01:00:00Z'), at = now.toISOString();
    const policy = loadFleetConductorPolicy();
    const head = 'abcdef1234567890abcdef1234567890abcdef12';
    const goals: Ledger['goals'] = {}, batches: Ledger['batches'] = {};
    for (const id of ['BIG', 'AT-CAP']) {
      goals[id] = { id, kind: 'implement', title: id, version: 'test', world: 'ops', priority: 'P0', done: '', route: 'goal', why: '', status: 'placed', batch: id, host: id, attempts: 0, at, triedHosts: [] };
      batches[id] = { id, at, host: id, executionPath, state: 'placed', goals: [id], account: null };
    }
    const ports = {
      hosts: () => ['BIG', 'AT-CAP'],
      readMission: (_host: string, id: string) => ({ status: 'done', summary: `CHILD_RESULT ${id} pr=${id === 'BIG' ? 41 : 42} head=${head}` }),
      readBatch: (id: string) => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'done', summary: `CHILD_RESULT ${id} pr=${id === 'BIG' ? 41 : 42} head=${head}` }] }),
      prView: (pr: number) => ({ state: 'OPEN', isDraft: true, head, branch: `b${pr}`, changedFiles: policy.foreignPr.fileCap + (pr === 41 ? 1 : 0) }),
      repairFacts: () => ({ files: Array.from({ length: policy.foreignPr.fileCap + 1 }, (_, i) => `f${i}`), conflict: false }),
    } as unknown as ConductorPorts;
    const d = { dir, now, policy, runId: 'test', ports };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches, pregates: {} }));
    expect(nodeHarvest(d).queued).toEqual([42]);
    const ledger = readLedger(d);
    expect(ledger.goals.BIG?.status).toBe('autopsy');
    expect(ledger.goals['AT-CAP']?.status).toBe('done');
    expect(ledger.pregates['41']).toBeUndefined();
    expect(ledger.pregates['42']?.state).toBe('queued');
    expect(ledger.recentOutcomes).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'BIG', ok: false, shape: 'oversized-pr' }), expect.objectContaining({ id: 'AT-CAP', ok: true })]));
    expect(ledger.batches.BIG?.outcomes?.[0]).toMatchObject({ class: 'agent-fail', failureClass: 'oversized-pr', reason: expect.stringContaining('oversized-pr') });
    expect(ledger.batches['AT-CAP']?.outcomes?.[0]?.class).toBe('pr');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
