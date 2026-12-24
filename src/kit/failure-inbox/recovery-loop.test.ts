// FU-RECOVERY-9AA42639F3500E42032A-27: a recovery goal whose first capsule failed was rewritten `verified` with attempts
// left at 0, so every later sweep placed it again. One failed capsule is placed again; attempts past placement.retry_max stay failed.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, readLedger, type ConductorPorts } from '../fleet-conductor/graph-nodes.js';
import { writeJsonAtomic } from '../homeostasis/ledger.js';
import { loadPipelineCheckPolicy } from '../pipeline-check/index.js';
import { failures, submitFailure, sweepFailures } from './index.js';

const NOW = Date.parse('2026-12-21T00:00:00Z');

test('a failed recovery capsule is placed again once, then kept failed once placement.retry_max is spent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'recovery-loop-'));
  try {
    await submitFailure('RECOVERY loop kept placing a failed capsule', { kind: 'loop', ref: 'recovery', by: 'WATCH' }, root, NOW);
    await sweepFailures(root, NOW, { brain: async () => 'P0 surgery STRUCTURAL', register() {} });
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    const policy = loadFleetConductorPolicy();
    const launches: string[] = [];
    const ports: ConductorPorts = {
      boards: () => ['0.4.23'], throughput: () => ({ lands: null, target: null }), boardList: () => [], boardSet: () => false,
      brain: async () => null, readBatch: () => null, pregateStart: () => ({ ok: false, detail: 'unused' }), pregatePoll: () => null,
      prReady: () => false, mail: () => true, prView: () => null, hosts: () => ['hand-1'], preemptible: () => false,
      launch: (_host, batch) => { launches.push(batch); return { ok: true, detail: 'placed' }; },
      accountPin: () => ({ account: null, why: 'sim' }),
    };
    const place = (min: number) => nodePlace({ dir, now: new Date(NOW + min * 60_000), policy, ports, runId: 'tick-' + min });
    const goal = () => Object.values(readLedger({ dir }).goals)[0]!;
    const failCapsule = (summary: string) => {
      const ledger = readLedger({ dir });
      for (const batch of Object.values(ledger.batches)) if (batch.state === 'placed') batch.state = 'harvested';
      const row = Object.values(ledger.goals)[0]!;
      ledger.goals[row.id] = { ...row, status: 'failed', summary, pr: null, host: 'hand-1', triedHosts: ['hand-0'], files: ['src/example.ts'] };
      writeJsonAtomic(join(dir, 'ledger.json'), ledger);
    };
    expect(place(1).outcome).toBe('placed');
    expect(launches).toEqual(['fc-202612210001-10']);
    failCapsule('first capsule failed');
    // The sweep that sees the failure only reopens the inbox row. The next sweep is the one that places again.
    await sweepFailures(root, NOW + 2 * 60_000, { brain: async () => 'P0 surgery STRUCTURAL', register() {} });
    expect(failures(root)[0]?.status).toBe('new');
    expect(goal().status).toBe('failed');
    await sweepFailures(root, NOW + 3 * 60_000, { brain: async () => 'P0 surgery STRUCTURAL', register() {} });
    const replaced = goal() as typeof spent & { previousRepairs?: { status: string; summary?: string }[] };
    expect(replaced.status).toBe('verified');
    expect(replaced.triedHosts).toEqual(['hand-0', 'hand-1']);
    expect(replaced.files).toEqual(['src/example.ts']);
    expect(replaced.attempts).toBe(1); // 출처: graphs/policies/fleet-conductor.yaml placement.retry_max — one failed capsule spends one attempt
    expect(replaced.previousRepairs).toEqual([expect.objectContaining({ status: 'failed', summary: 'first capsule failed' })]);
    expect(place(4).outcome).toBe('placed');
    expect(launches).toEqual(['fc-202612210001-10', 'fc-202612210004-11']);
    // Same failure again, already at the placement budget: the goal stays failed and is not launched.
    const spent = goal();
    const ledger = readLedger({ dir });
    for (const batch of Object.values(ledger.batches)) if (batch.state === 'placed') batch.state = 'harvested';
    ledger.goals[spent.id] = { ...spent, status: 'failed', attempts: policy.placement.retryMax, summary: 'retries spent', pr: null };
    writeJsonAtomic(join(dir, 'ledger.json'), ledger);
    await sweepFailures(root, NOW + 5 * 60_000, { brain: async () => 'P0 surgery STRUCTURAL', register() {} });
    await sweepFailures(root, NOW + 6 * 60_000, { brain: async () => 'P0 surgery STRUCTURAL', register() {} });
    expect(goal()).toMatchObject({ status: 'failed', attempts: policy.placement.retryMax, summary: 'retries spent' });
    expect(failures(root)[0]?.error).toBe('Error: Repair attempts spent (' + (policy.placement.retryMax + 1) + ')');
    expect(place(7).outcome).toBe('none');
    expect(launches).toHaveLength(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
