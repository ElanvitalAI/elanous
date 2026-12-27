import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { installFakeGit } from '../../ux-sim/sim-world/elan-organ/COREFIX-50805.js';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';
import { liveElanImplementWorld, startSubagentBody } from '../elan-implement/live.js';
import type { Lease } from '../elan-implement/index.js';

for (const scene of ['ELAN-ORGAN-RELEASE-LEDGER-DEVICE', 'UX-SUPER-ELAN-LIVE-PROOF']) {
  test(`elan-organ/${scene}`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'ux-super-'));
    try {
      const result = await runSimWorlds({
        worldId: 'elan-organ', engine: 'graph', seed: 1, only: scene, stateRoot,
        runId: 'ux-super-elan-live', expectBaseFile: null, isolate: 'inline',
      });
      expect(result.scenarios.map(row => [row.scenario, row.verdict, row.diffFirstLine])).toEqual([
        [scene, 'pass', null],
      ]);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 120_000);
}

test('subagent body sends an eligible repair to the CLI door and preserves refusal', async () => {
  const calls: string[] = [];
  const ports = {
    runs: '/unused', allowedBrains: ['codex'],
    exists: (_path: string) => { calls.push('exists'); return false; },
    mkdir: (_path: string) => { calls.push('mkdir'); },
    git: (_args: readonly string[]) => { calls.push('git'); return { status: 0, stderr: '' }; },
    cli: async (task: { cell: string; brief: string; brain: string }) => {
      calls.push(JSON.stringify(task));
      return { refused: 'worker unavailable' };
    },
  };
  const task = { cell: 'M5-SUBAGENT-BODY-DOOR', pr: 24, brief: 'Repair the branch', brain: 'codex', branch: 'fleet/body-door', head: 'abc' };
  expect(await startSubagentBody(task, ports)).toEqual({ refused: 'worker unavailable' });
  expect(calls).toEqual(['{"cell":"M5-SUBAGENT-BODY-DOOR","brief":"Repair the branch","brain":"codex"}']);
  calls.length = 0;
  expect(await startSubagentBody({ ...task, brain: 'unknown' }, ports)).toEqual({ refused: 'no eligible mission brain' });
  expect(calls).toEqual([]);
});

test('live subagent observes and stops an already-removed legacy worktree twice', async () => {
  const root = mkdtempSync(join(tmpdir(), 'legacy-subagent-'));
  try {
    const world = await liveElanImplementWorld(root, 'DSP');
    const lease: Lease = {
      cell: 'M5-SUBAGENT-BODY-DOOR', pr: 24, kind: 'repair', body: 'subagent', door: 'subagent',
      run: `worktree:${join(root, 'already-removed')}`, startHead: 'a'.repeat(40),
      startedAt: '2026-12-24T00:00:00Z', n: 1, tried: ['subagent'], quietTicks: 0,
    };
    expect(await world.doors.subagent.observe(lease)).toEqual({ state: 'gone', note: 'PR branch worktree has no worker' });
    await world.doors.subagent.stop(lease, 'cleanup');
    expect(await world.doors.subagent.observe(lease)).toEqual({ state: 'gone', note: 'PR branch worktree has no worker' });
    await world.doors.subagent.stop(lease, 'cleanup again');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('COREFIX-50805 fake git creates an observable empty log before invocation', () => {
  const root = mkdtempSync(join(tmpdir(), 'corefix-git-empty-'));
  try {
    const log = join(root, 'git.log');
    installFakeGit(join(root, 'bin'), log);
    expect(readFileSync(log, 'utf8')).toBe('');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('COREFIX-50805 fake git records real invocations', () => {
  const root = mkdtempSync(join(tmpdir(), 'corefix-git-'));
  try {
    const log = join(root, 'git.log');
    const git = installFakeGit(join(root, 'bin'), log);
    const result = spawnSync(git, ['worktree', 'add', '/tmp/example'], { encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(readFileSync(log, 'utf8')).toBe('worktree add /tmp/example\n');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('COREFIX-50805 fake git records invocations when its log path contains an apostrophe', () => {
  const root = mkdtempSync(join(tmpdir(), "corefix-git-'"));
  try {
    const log = join(root, 'git.log');
    const git = installFakeGit(join(root, 'bin'), log);
    const result = spawnSync(git, ['fetch', 'origin'], { encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(readFileSync(log, 'utf8')).toBe('fetch origin\n');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('elan-organ/COREFIX-50805 live subagent door refuses a PR worktree without a worker', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'corefix-50805-'));
  try {
    const result = await runSimWorlds({
      worldId: 'elan-organ', engine: 'graph', seed: 1, only: 'COREFIX-50805', stateRoot,
      runId: 'corefix-50805-live', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.scenario, row.verdict, row.diffFirstLine])).toEqual([
      ['COREFIX-50805', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
