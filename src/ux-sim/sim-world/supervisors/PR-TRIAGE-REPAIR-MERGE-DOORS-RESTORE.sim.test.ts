import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnLand } from '../../../cli/land-graph-cli.js';
import { liveJobPorts, missionHome, standingJobs } from '../../../kit/pr-triage/node.js';
import { loadRepairPolicy, readRepairRows, repairPr } from '../../../kit/smart-merge/repair-lane.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './PR-TRIAGE-REPAIR-MERGE-DOORS-RESTORE.js';

const scene = simWorldScenarios[0]!;
test(scene.title, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'triage-doors-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await scene.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);

test('interrupted repair retries, then records a long focused run and its pushed head exactly once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'triage-repair-'));
  try {
    const row = { pr: 7, head: 'a'.repeat(40), cls: 'C' as const, why: 'ratchet', rule: 1,
      owner: '', cell: null, title: 'repair', branch: 'change' };
    const newHead = 'b'.repeat(40);
    const stdout = JSON.stringify({ pr: row.pr, head: row.head, result: 'repaired', newHead });
    let calls = 0;
    const ports = await liveJobPorts(async (_cmd, args, { timeoutMs }) => {
      expect(args).toContain('repair');
      // Simulate a terminated child with buffered JSON, then 10 min focused + merge and push.
      const interrupted = ++calls === 1 || timeoutMs < 15 * 60_000; // 출처: #48651 land-graph-cli repair one child budget.
      return { status: interrupted ? null : 0, stdout, stderr: '' };
    });
    const send = () => standingJobs(root, new Date(), { ...ports, repairHosts: () => [] }).send(row);
    const ledger = () => JSON.parse(readFileSync(join(missionHome(root), 'ledger.json'), 'utf8'));
    expect(await send()).toMatchObject({ state: 'failed', why: expect.stringContaining('interrupted') });
    expect(ledger().jobs).toEqual({});
    expect(ledger().repairs).toEqual({});
    expect(readRepairRows(root)).toEqual([]);
    expect((await send()).state).toBe('launched');
    expect((await send()).state).toBe('launched-before');
    expect(calls).toBe(2);
    expect(ledger().repairs).toEqual({ 7: 1 });
    expect(Object.keys(ledger().jobs)).toEqual([`C:7:${row.head}`]);
    expect(readRepairRows(root)).toEqual([expect.objectContaining({ pr: 7, head: row.head, result: 'repaired', newHead })]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a child exiting zero on termination still reports interruption', async () => {
  const result = await spawnLand('sh', ['-c', 'trap "exit 0" TERM; echo ready; sleep 30'], {
    cwd: tmpdir(), env: process.env, timeoutMs: 500, // 출처: #48651 exercise the spawnLand termination path
  });
  expect(result.stdout.trim()).toBe('ready');
  expect(result.status).toBeNull();
});

test('repair interrupted after push recovers only the exact remote candidate without replay', async () => {
  const world = new GitWorld({ 'README.md': 'base\n' });
  const root = world.root;
  try {
    const head = world.onBranch('change', { 'own.ts': 'export const own = true;\n' }, 'own change', 'main');
    world.onMain({ 'other.ts': 'export const other = true;\n' });
    const row = { pr: 7, head, cls: 'C' as const, why: 'ratchet', rule: 1,
      owner: '', cell: null, title: 'repair', branch: 'change' };
    let calls = 0;
    const ports = await liveJobPorts(async () => {
      let stderr = '';
      if (++calls === 1) stderr = `repair-push 7 ${head} ${'b'.repeat(40)}\n`;
      else repairPr({ ...row, repo: world.land, lockDir: world.lockDir,
        onPushAttempt: candidate => { stderr = `repair-push 7 ${head} ${candidate}\n`; } },
        { ...loadRepairPolicy()!, generators: [], fix: [] },
        { exec: () => ({ ok: true, out: '' }), focused: () => ({ ok: true, why: '' }) });
      // Lose the outcome after the real push. Neither invocation returns success or JSON.
      return { status: null, stdout: '', stderr };
    }, world.land);
    const send = () => standingJobs(root, new Date(), { ...ports, repairHosts: () => [] }).send(row);
    expect((await send()).state).toBe('failed');
    expect(readRepairRows(root)).toEqual([]);
    expect((await send()).state).toBe('launched');
    expect((await send()).state).toBe('launched-before');
    expect(calls).toBe(2);
    const newHead = world.remoteHead('change');
    expect(newHead).not.toBe(head);
    const ledger = JSON.parse(readFileSync(join(missionHome(root), 'ledger.json'), 'utf8'));
    expect(ledger.repairs).toEqual({ 7: 1 });
    expect(Object.keys(ledger.jobs)).toEqual([`C:7:${head}`]);
    expect(readRepairRows(root)).toEqual([expect.objectContaining({ pr: 7, head, result: 'repaired', newHead })]);
  } finally {
    world.dispose();
  }
});
