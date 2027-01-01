import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { recordFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { loadFleetConductorPolicy, nodeWrite, readLedger, type ConductorDeps } from '../../../kit/fleet-conductor/graph-nodes.js';
import { repairEntryInput } from './main-repair-named-fixture.js';

const at = Date.parse('2026-12-25T00:00:00Z');

test('both isolated histories reach the recovery and conductor goal entries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-inputs-'));
  try {
    for (const mode of ['changed', 'none-found'] as const) {
      const input = repairEntryInput(join(root, mode), mode);
      const id = `FU-MAIN-SIM-${mode.toUpperCase()}`;
      expect(Object.keys(readLedger({ dir: input.ledger }).goals)).toEqual([]);
      recordFailure(input.failure, { kind: 'test', ref: input.failure, goalId: id, by: 'SIM', evidence: 'synthetic assertion failure' }, input.state, at);
      const helpers = { brain: async () => 'P0 medium STRUCTURAL', register() {}, mainGit: gitAt(input.repository.cwd) };
      await sweepFailures(input.state, at, helpers);
      expect(readLedger({ dir: input.ledger }).goals[id]?.kind).toBe('main-red');
      await sweepFailures(input.state, at + 1000, helpers);
      expect(Object.keys(readLedger({ dir: input.ledger }).goals)).toEqual([id]);
      const row = { id, version: '0.4.25', kind: 'main-red', world: 'ops', priority: 'P0', title: 'repair failing test', done: 'green', route: 'goal', why: input.failure, status: 'routed', attempts: 0, at: new Date(at).toISOString(), triedHosts: [] };
      const otherDir = join(root, `${mode}-conductor`);
      mkdirSync(otherDir);
      writeFileSync(join(otherDir, 'ledger.json'), JSON.stringify({ goals: { [id]: row }, batches: {}, pregates: {} }));
      const deps = { dir: otherDir, now: new Date(at), runId: 'sim', policy: loadFleetConductorPolicy(), ports: { brain: async () => null } } as unknown as ConductorDeps;
      expect((await nodeWrite(deps)).outcome).toBe('ok');
      expect(readLedger({ dir: otherDir }).goals[id]?.status).toBe('written');
      expect((await nodeWrite(deps)).outcome).toBe('none');
      expect(Object.keys(readLedger({ dir: otherDir }).goals)).toEqual([id]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000); // source: 내부 문서 `SIMKIT` — bound the simulated scene.

test('concurrent reports and an interrupted ledger leave one recoverable goal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-recovery-'));
  try {
    const input = repairEntryInput(root, 'changed');
    const id = 'FU-MAIN-SIM-CONCURRENT';
    const module = new URL('../../../kit/failure-inbox/index.ts', import.meta.url).href;
    const script = `import { recordFailure } from ${JSON.stringify(module)}; recordFailure(${JSON.stringify(input.failure)}, { kind: 'test', ref: ${JSON.stringify(input.failure)}, goalId: ${JSON.stringify(id)}, by: 'SIM', evidence: 'synthetic assertion failure' }, ${JSON.stringify(input.state)}, ${at});`;
    const processes = [Bun.spawn([process.execPath, '-e', script], { stdout: 'ignore', stderr: 'pipe' }), Bun.spawn([process.execPath, '-e', script], { stdout: 'ignore', stderr: 'pipe' })];
    expect(await Promise.all(processes.map(p => p.exited))).toEqual([0, 0]);
    const helpers = { brain: async () => 'P0 medium STRUCTURAL', register() {}, mainGit: gitAt(input.repository.cwd) };
    writeFileSync(join(input.ledger, 'ledger.json'), '{broken');
    const failed = await sweepFailures(input.state, at, helpers);
    expect(failed.status).toBe('failed');
    writeFileSync(join(input.ledger, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
    await sweepFailures(input.state, at + 1000, helpers);
    expect(Object.keys(readLedger({ dir: input.ledger }).goals)).toEqual([id]);
    await sweepFailures(input.state, at + 2000, helpers);
    expect(Object.keys(readLedger({ dir: input.ledger }).goals)).toEqual([id]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000); // source: 내부 문서 `SIMKIT` — bound the simulated scene.
