import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadLeases, saveLeases } from '../../../res-graphs/burst.js';
import { runNode } from '../../../res-graphs/res-nodes.js';
import { readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldScenarios } from './lease-stop-machine-row.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simCli } from '../../in-process-cli.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'lease-stop-row-')); dirs.push(dir);
  const root = join(dir, 'res'); const state = join(dir, 'state');
  mkdirSync(join(root, 'runs'), { recursive: true });
  // aws2 is a fleet host in graphs/policies/guardian-spot-workers.yaml.
  saveLeases(root, [{ id: 'lease-test', host: 'aws2', ttlMin: 60, budgetUsd: null, reason: 'test', requester: 'test', state: 'active', requestedAt: '2026-12-09T00:00:00Z' }]);
  writeFileSync(join(root, 'runs', 'test.json'), JSON.stringify({ host: 'aws2', leaseId: 'lease-test', purpose: 'lease' }));
  const ctx = { graphId: 'res-burst-lease', runId: 'test', nodeInput: { root }, input: { vars: { stateRoot: state, seatState: dir } } };
  const rows = () => readResourceLedger(resourceLedgerPath(state)).filter(e => e.event === 'world-host-change' && e.host === 'aws2' && e.change === 'stopped');
  const receipts = () => readFileSync(join(root, 'receipts.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  return { root, state, ctx, rows, receipts };
}
for (const command of ['run-stop', 'run-fail'] as const) {
  test(`${command} writes exactly one stopped machine row`, () => {
    const f = fixture(); let calls = 0;
    const deps = { stepdownHold: () => null, actuate: () => { calls++; return { status: 0, stdout: '', stderr: '' }; } };
    expect(runNode(command, f.ctx, deps).outcome).toBe('ok');
    expect(f.receipts().find(r => r.kind === 'lease-stopped')).toMatchObject({ final: command === 'run-stop' ? 'stopped' : 'failed', exit: 0 });
    expect(f.rows()).toHaveLength(1);
    expect(f.rows()[0]).toMatchObject({ by: 'res-burst-lease', reason: `lease lease-test ${command === 'run-stop' ? 'stopped' : 'failed'}` });
    expect(loadLeases(f.root)[0]?.state).toBe(command === 'run-stop' ? 'stopped' : 'failed');
    runNode(command, f.ctx, deps);
    expect(f.rows()).toHaveLength(1);
    expect(calls).toBe(1);
  });
}
test('guardian scenes run against isolated real ledgers', async () => {
  for (const scene of simWorldScenarios) {
    for (const seed of [1, 2, 3]) {
      const universeRoot = mkdtempSync(join(tmpdir(), 'lease-stop-scene-')); dirs.push(universeRoot);
      const ctx = { universeRoot, seed, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
      expect(await scene.run(ctx)).toEqual({ ok: true });
    }
  }
}, 120_000);
test('registered guardian scenes run through isolated CLI', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'lease-stop-cli-')); dirs.push(stateRoot);
  for (const scene of simWorldScenarios) {
    for (const seed of [1, 2, 3]) {
      const runId = `${scene.id}-${seed}`;
      const result = await simCli(['--config-dir', stateRoot, 'sim', 'world', 'run', 'guardian', '--only', scene.id, '--engine', 'both', '--seed', String(seed), '--run-id', runId],
        { mode: 'spawn', stateRoot, configRoot: stateRoot, allowPaths: [['sim', 'world', 'run']] });
      expect(result.exitCode, result.stderr).toBe(0);
      const summary = JSON.parse(readFileSync(join(stateRoot, 'sim-world', runId, 'summary.json'), 'utf8'));
      expect(summary.ok).toBe(true);
      expect(summary.scenarios.map((row: { verdict: string }) => row.verdict)).toEqual(['pass', 'pass']);
    }
  }
}, 120_000);
test('failed VM stop preserves draining and writes no machine change', () => {
  const f = fixture();
  expect(runNode('run-stop', f.ctx, { stepdownHold: () => null, actuate: () => ({ status: 1, stdout: '', stderr: 'failed' }) }).outcome).toBe('fail');
  expect(loadLeases(f.root)[0]?.state).toBe('draining');
  expect(f.receipts().at(-1)).toMatchObject({ kind: 'lease-stop-failed', exit: 1 });
  expect(f.rows()).toHaveLength(0);
});
test('ledger refusal preserves stopped lease and explains the refusal', () => {
  const f = fixture();
  writeFileSync(join(f.root, 'runs', 'test.json'), JSON.stringify({ host: 'invalid host', leaseId: 'lease-test', purpose: 'lease' }));
  const calls: string[][] = [];
  expect(runNode('run-stop', f.ctx, { stepdownHold: () => null, actuate: (...args) => { calls.push(args); return { status: 0, stdout: '', stderr: '' }; } }).outcome).toBe('ok');
  expect(calls).toEqual([['stop', 'invalid host', 'lease-test']]);
  expect(loadLeases(f.root)[0]?.state).toBe('stopped');
  expect(f.receipts().at(-1)).toMatchObject({ kind: 'lease-stopped', exit: 0, note: expect.stringContaining('machine change record failed: bad host name') });
  expect(readResourceLedger(resourceLedgerPath(f.state)).filter(e => e.event === 'world-host-change')).toHaveLength(0);
});
test('ledger failure preserves stopped lease and adds a receipt note', () => {
  const f = fixture(); writeFileSync(f.state, 'not a directory');
  expect(runNode('run-stop', f.ctx, { stepdownHold: () => null, actuate: () => ({ status: 0, stdout: '', stderr: '' }) }).outcome).toBe('ok');
  expect(loadLeases(f.root)[0]?.state).toBe('stopped');
  expect(f.receipts().at(-1)).toMatchObject({ kind: 'lease-stopped', exit: 0, note: expect.stringContaining('machine change record failed:') });
});
