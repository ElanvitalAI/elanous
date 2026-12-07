import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requestReclaim } from './ledger.js';
import type { DiskStewardDeps } from './steward.js';
import { reclaimRecoveryTargets, runDiskRecovery, type RecoveryPorts } from './recovery.js';

test('dirty worktree is observed twice, excluded from cleanup, and assignment recovers after 10 GiB', async () => {
  const calls: string[] = [];
  let cleaned = false;
  const ports: RecoveryPorts = {
    readDisk: () => ({ ok: true, value: {
      df: cleaned ? '12Gi available' : '258Mi available',
      freeBytes: cleaned ? 12 * 1024 ** 3 : 258 * 1024 ** 2,
      filesystem: 'fixture-data',
    } }),
    readStatus: () => ({ ok: true, value: '?? pending.txt\n' }),
    readAssignment: () => ({ ok: true, value: cleaned ? 'assignable' : 'stopped' }),
    cleanup: async targets => {
      calls.push(...targets.map(target => target.path));
      cleaned = true;
      return { ok: true, value: calls };
    },
  };
  const result = await runDiskRecovery({ volume: '/data', targets: [
    { path: '/dirty', kind: 'worktree' }, { path: '/cache', kind: 'tmp' },
  ] }, ports);
  expect(result).toMatchObject({ verdict: 'pass', evidence: {
    before: { status: { '/dirty': '?? pending.txt\n' }, assignment: 'stopped' },
    after: { status: { '/dirty': '?? pending.txt\n' }, assignment: 'assignable' },
  } });
  expect(calls).toEqual(['/cache']);
});

test('scoped steward removes a clean linked worktree and leaves unrelated ledger requests alone', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'disk-recovery-')));
  try {
    const repo = join(root, 'repo');
    const tree = join(root, 'linked');
    const scratch = join(root, 'unrelated');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
    git('init', '--quiet', '--template=', repo);
    git('-C', repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'Initial commit');
    git('-C', repo, 'worktree', 'add', '--detach', tree);
    mkdirSync(scratch);
    const stateDir = join(root, 'steward');
    const ledgerPath = join(stateDir, 'requests.jsonl');
    expect(requestReclaim({ path: scratch, kind: 'tmp' }, { ledgerPath }).ok).toBe(true);
    const ledgerBefore = readFileSync(ledgerPath, 'utf8');
    const deps: DiskStewardDeps = {
      stateDir, ledgerPath, protectedRoots: [],
      listOpenPrs: () => ({ ok: true, value: { heads: new Set(), shas: new Set() } }),
      listLiveDirectories: () => ({ ok: true, value: [] }),
    };

    expect(await reclaimRecoveryTargets([{ path: tree, kind: 'worktree' }], deps))
      .toEqual({ ok: true, value: [tree] });
    expect(existsSync(tree)).toBe(false);
    expect(existsSync(scratch)).toBe(true);
    expect(readFileSync(ledgerPath, 'utf8')).toBe(ledgerBefore);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
