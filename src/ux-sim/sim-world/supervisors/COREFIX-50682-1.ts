// COREFIX-50682-1: An old orphan worktree (gitdir missing, git cannot read it) must be kept fail-closed and recorded in `kept`, never salvaged-and-removed.
// Real: git, origin as a bare repository, linked worktrees, runHandWtAge. Stand-ins: the clock, free space, busy paths.
import { deepStrictEqual, equal } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isOrphanTree, liveHandWtAgeDeps, loadHandWtAgePolicy, runHandWtAge, type HandWtAgeDeps } from '../../../kit/reap/hand-wt-age.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50682-1',
  title: 'An old orphan worktree whose gitdir is unreadable is kept fail-closed and counted in kept',
  async run(ctx) {
    const base = mkdtempSync(join(tmpdir(), 'corefix-50682-1-'));
    try {
      const origin = join(base, 'origin.git');
      const home = join(base, 'home');
      const hands = join(home, 'hands');
      const seat = join(hands, 'TC', 'worktrees');
      mkdirSync(seat, { recursive: true });

      const git = (cwd: string, ...args: string[]) => execFileSync(
        'git',
        ['-c', 'user.email=sim@elanous.local', '-c', 'user.name=SimKit', '-c', 'init.defaultBranch=main', ...args],
        { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
      ).trim();

      git(base, 'init', '-q', '--bare', origin);
      const src = join(base, 'src');
      git(base, 'clone', '-q', origin, src);
      writeFileSync(join(src, 'base.txt'), 'base\n');
      git(src, 'add', '-A');
      git(src, 'commit', '-qm', 'base');
      git(src, 'push', '-q', 'origin', 'HEAD:main');

      const orphan = join(seat, 'orphan-wt');
      git(src, 'worktree', 'add', '-q', '-b', 'orphan-branch', orphan);
      writeFileSync(join(orphan, 'wip.txt'), 'unsaved work\n');
      rmSync(join(src, '.git', 'worktrees', 'orphan-wt'), { recursive: true, force: true });
      equal(isOrphanTree(orphan), true);

      const healthy = join(seat, 'healthy-wt');
      git(src, 'worktree', 'add', '-q', '-b', 'healthy-branch', healthy);

      const policy = loadHandWtAgePolicy();
      const day = 24 * 60 * 60_000;   // not-policy: unit conversion
      const deps: HandWtAgeDeps = {
        ...liveHandWtAgeDeps,
        now: () => new Date(Date.now() + (policy.maxAgeDays + 1) * day),
        freeMb: () => 100,   // pressure mode (under policy.pressure.freeMbBelow)
        busyPaths: () => [],
      };

      const receipt = runHandWtAge({ root: hands, homeDir: home, apply: true, policy }, deps);
      ctx.recorder.event('pass', { removed: receipt.removed, salvaged: receipt.salvaged, kept: receipt.kept });

      equal(existsSync(orphan), true);
      equal(existsSync(join(orphan, 'wip.txt')), true);
      deepStrictEqual(receipt.removed, [healthy]);
      deepStrictEqual(receipt.salvaged, []);
      equal(receipt.kept['git-unreadable'], 1);
      return { ok: true };
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  },
}];
