// The capsule's salvage lists only its own commits — even when the repo's remote-tracking refs are stale (22:20 measure:
// `rev-list HEAD --not --remotes` patched 6~7 default-branch commits as the capsule's). Real git in a temp repo.
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChildHarnessFleetDriver, realChildHarnessHost } from './fleet-child-harness.js';
import type { FleetDriverPolicy } from './fleet.js';

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });

test('stale remotes: salvage patches = the capsule commits only (2), not the default-branch commits after the stale ref', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'capsule-salvage-'));
  try {
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'remote-known');
    git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD'); // the remote ref stops here (stale)
    for (let i = 1; i <= 6; i++) git(repo, 'commit', '-q', '--allow-empty', '-m', `main-newer-${i}`);
    const policy: FleetDriverPolicy = {
      id: 'child-harness', label: 'child harness', contractKind: 'cli', receives: [], operations: ['spawn', 'collect', 'stop'],
      collectTailLines: 5, defaultRuntime: 'sh',
      runtimes: { sh: ['sh', '-c', 'git -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -q --allow-empty -m mine-1 && git -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -q --allow-empty -m mine-2 && echo {goal}'] },
      cost: { rssMb: null, minutes: null, source: 'test' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
    };
    const d = createChildHarnessFleetDriver({ ...realChildHarnessHost, prExists: () => true }); // done names its PR (CHILD-HARNESS-DONE-NEEDS-ARTIFACT)
    const s = await d.spawn({ goal: 'two-commits https://github.com/o/r/pull/42002', owner: 'test', params: { repo } }, policy, () => {});
    const c = await d.cleanup!(s.ref, policy);
    const patches = c.salvaged.filter((f) => f.endsWith('.patch'));
    expect(patches.length).toBe(2);
    expect(c.removed.length).toBe(1);
    expect(existsSync(join(repo, '.worktrees', 'capsule', s.ref))).toBe(false);
    expect(readdirSync(join(repo, '.worktrees', 'capsule-salvage', s.ref)).filter((f) => f.endsWith('.patch')).length).toBe(2);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
