import { expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../failure-inbox/index.js';
import { conductorTestDir } from './conductor-test-dir.js';
import {
  isRepairDiffRefused,
  loadFleetConductorPolicy,
  nodeHarvest,
  readLedger,
  type ConductorPorts,
} from './graph-nodes.js';

const DONE_REPLY =
  "started-from=ad0384a618c9ddc5b51864bcca25472166e8f36b Added and committed the SimKit proof scene. (2) Failure is not success: missing/non-ancestor 'repair-target' is refused with 'repair-diff-refused'.\n" +
  'CAPSULE_SHIP FU-RECOVERY-ECC6F28B5356C7C94101-19849 branch=capsule/94a5a002-7f9 head=d5140513cdac66dcda87f4f45ff60f21bf3e4223';

const REAL_REFUSAL =
  'incomplete blocked · repair-diff-refused — push refused. Repair diff refused for 53c11d8fdce4068feb93df5f19b441dd581ff94a at d56aa763d3b1ca3ff15b30be03d93aa7ebb9cc7f: Error: files 7/60, outside target 4/3: a.ts · turns 3 · session s-1';

test('isRepairDiffRefused distinguishes real refusals from done replies and prose quotes', () => {
  expect(isRepairDiffRefused('done', DONE_REPLY)).toBe(false);
  expect(isRepairDiffRefused('blocked', 'incomplete blocked · max turns · turns 20 · session s-2 · last reply: repair-diff-refused')).toBe(false);
  expect(isRepairDiffRefused('', '')).toBe(false);
  expect(isRepairDiffRefused('blocked', REAL_REFUSAL)).toBe(true);
  expect(isRepairDiffRefused('failed', 'repair-diff-refused Repair diff refused for 1111111111111111111111111111111111111111 at 2222222222222222222222222222222222222222: Error: outside target')).toBe(true);
});

test('missing and malformed batch results never settle the goal', () => {
  for (const response of [null, new Error('batch unreadable'), '{broken', '{}', JSON.stringify({ envelopes: [{ id: 'G', summary: 'repair-diff-refused' }] }), JSON.stringify({ envelopes: [{ state: 'done', summary: 'repair-diff-refused' }] })]) {
    const dir = conductorTestDir('repair-invalid-batch-');
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
        goals: { G: { id: 'G', title: 'G', done: '', batch: 'b', status: 'placed' } },
        batches: { b: { id: 'b', goals: ['G'], executionPath: 'subagent', state: 'placed', host: 'spot-1' } },
      }));
      const ports: Partial<ConductorPorts> = { hosts: () => ['spot-1'], proposalSnapshot: () => [], readBatch: () => {
        if (response instanceof Error) throw response;
        return response;
      } };
      try {
        nodeHarvest({ dir, policy: loadFleetConductorPolicy(), runId: 'bad', now: new Date('2026-12-30T00:00:00Z'), ports: ports as ConductorPorts });
      } catch (error) {
        expect(error).toBe(response);
      }
      const status = readLedger({ dir }).goals.G?.status;
      expect(status).toBeTruthy();
      expect(['done', 'passed', '0']).not.toContain(status);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('nodeHarvest does not file a repair-diff-refused failure for a done envelope mentioning the token', () => {
  const dir = conductorTestDir('repair-diff-refused-harvest-');
  const root = join(dir, '..', '..');
  try {
    const fleetDir = join(root, 'agents', 'fleet');
    mkdirSync(fleetDir, { recursive: true });
    const policy = loadFleetConductorPolicy();
    writeFileSync(
      join(fleetDir, 'ledger.json'),
      JSON.stringify({
        goals: {
          G_DONE: { id: 'G_DONE', title: 'G_DONE', done: '', batch: 'b1', status: 'placed' },
          G_REFUSED: { id: 'G_REFUSED', title: 'G_REFUSED', done: '', batch: 'b2', status: 'placed' },
          G_MALFORMED: { id: 'G_MALFORMED', title: 'G_MALFORMED', done: '', batch: 'b3', status: 'placed' },
        },
        batches: {
          b1: { id: 'b1', goals: ['G_DONE'], executionPath: 'subagent', ship: { env: policy.ship.env }, state: 'placed', host: 'spot-1' },
          b2: { id: 'b2', goals: ['G_REFUSED'], executionPath: 'subagent', state: 'placed', host: 'spot-2' },
          b3: { id: 'b3', goals: ['G_MALFORMED'], executionPath: 'subagent', state: 'placed', host: 'spot-3' },
        },
      }),
    );
    const responses: Record<string, string> = {
      b1: JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'G_DONE', state: 'done', summary: DONE_REPLY }] }),
      b2: JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'G_REFUSED', state: 'blocked', summary: REAL_REFUSAL }] }),
      b3: JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'G_MALFORMED', state: '', summary: '' }] }),
    };
    const ports: Partial<ConductorPorts> = {
      hosts: () => ['spot-1', 'spot-2', 'spot-3'],
      proposalSnapshot: () => [],
      readBatch: (_host, batchId) => responses[batchId] ?? null,
    };
    nodeHarvest({ dir: fleetDir, policy, runId: 't1', now: new Date('2026-12-30T00:00:00Z'), ports: ports as ConductorPorts });
    const rows = failures(root).filter((r): r is typeof r & { ref: string } => typeof r.ref === 'string');
    expect(rows.filter(r => r.ref.startsWith('repair-diff-refused:')).map(r => r.ref)).toEqual(['repair-diff-refused:outside target']);
    expect(rows.filter(r => r.ref === 'repair-diff-refused:outside target')).toHaveLength(1);
    expect(readLedger({ dir: fleetDir }).goals.G_MALFORMED?.status).not.toBe('done');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
