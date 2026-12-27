// REFS-PACK-SCHEDULE — Scheduled pack-refs packs loose refs above threshold for gc.auto=0 repos without enabling gc, prune, or repack
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { convergeGitHost } from '../../../kit/git-ref-hygiene/host.js';
import { loadGitHygienePolicy } from '../../../kit/git-ref-hygiene/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]): string => execFileSync(
  'git',
  ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', ...args],
  { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
).trim();

function setupRepo(baseDir: string, name: string, relPath: string, gcAuto: string | null, branchCount: number) {
  const home = join(baseDir, name);
  const origin = join(home, 'origin.git');
  const repo = join(home, relPath);
  mkdirSync(join(repo, '..'), { recursive: true });
  git(home, 'init', '-q', '--bare', '--initial-branch', 'main', origin);
  git(home, 'clone', '-q', origin, repo);
  git(repo, 'checkout', '-q', '-B', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'Base');
  git(repo, 'push', '-q', 'origin', 'main');
  const baseSha = git(repo, 'rev-parse', 'main');
  for (let i = 1; i <= branchCount; i++) {
    const sha = git(repo, 'commit-tree', '-m', `commit-${i}`, '-p', baseSha, `${baseSha}^{tree}`);
    git(repo, 'update-ref', `refs/heads/loose-${String(i).padStart(2, '0')}`, sha);
  }
  if (gcAuto !== null) git(repo, 'config', '--local', 'gc.auto', gcAuto);
  git(repo, 'pack-refs', '--all');
  // Re-create loose refs after initial pack so only the newly created refs are loose, matching real accumulation.
  for (let i = 1; i <= branchCount; i++) {
    const sha = git(repo, 'commit-tree', '-m', `loose-${i}`, '-p', baseSha, `${baseSha}^{tree}`);
    git(repo, 'update-ref', `refs/heads/loose-${String(i).padStart(2, '0')}`, sha);
  }
  return { home, origin, repo, baseSha };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REFS-PACK-SCHEDULE',
    title: 'Scheduled pack-refs packs loose refs above threshold for gc.auto=0 repos without enabling gc, prune, or repack',
    async run(ctx) {
      const shipped = loadGitHygienePolicy();
      assert.equal(shipped.pack_refs?.loose_threshold, 500);
      const threshold = 5;
      const relPath = shipped.repos.repo_root!.paths[0]!;
      const policy = {
        ...shipped,
        pack_refs: { loose_threshold: threshold },
        repos: {
          repo_root: { ...shipped.repos.repo_root!, open_prs: false, allow_no_remote: true },
        },
      };

      const bin = join(ctx.universeRoot, 'bin');
      const cmdLog = join(ctx.universeRoot, 'git-cmds.log');
      const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
      mkdirSync(bin, { recursive: true });
      const installWrapper = (extraBody = '') => writeFileSync(
        join(bin, 'git'),
        `#!/bin/sh\nprintf '%s\\n' "$*" >> "${cmdLog}"\n${extraBody}\nexec "${realGit}" "$@"\n`,
        { mode: 0o755 },
      );

      const savedPath = process.env.PATH;
      try {
        installWrapper();
        process.env.PATH = `${bin}${delimiter}${savedPath}`;
        const now = Date.now();

        // 1. Over threshold with gc.auto=0 -> pack-refs --all runs; ref names + commits preserved; gc/prune/repack not run; gc.auto stays 0.
        const over = setupRepo(ctx.universeRoot, 'over-threshold', relPath, '0', 8);
        const expectedRefs = git(over.repo, 'for-each-ref', '--format=%(refname) %(objectname)').split('\n');
        rmSync(cmdLog, { force: true });
        const [overRow] = convergeGitHost(policy, now, over.home);
        assert.equal(overRow?.status, 'ok');
        assert.equal(overRow?.packed_refs, true);
        assert.ok((overRow?.loose_refs_before ?? 0) > threshold);
        assert.equal(overRow?.loose_refs_after, 0);
        assert.ok(existsSync(join(over.repo, '.git', 'packed-refs')));
        assert.deepEqual(git(over.repo, 'for-each-ref', '--format=%(refname) %(objectname)').split('\n'), expectedRefs);
        assert.equal(git(over.repo, 'config', '--get', 'gc.auto'), '0');
        const logged = readFileSync(cmdLog, 'utf8').split('\n').filter(Boolean);
        assert.ok(logged.some(line => line.startsWith('pack-refs --all')));
        assert.equal(logged.some(line => /^(gc|prune|repack)\b/.test(line)), false);

        // 2. Repeated run right after -> loose refs are 0 (<= threshold), pack-refs does NOT run again.
        rmSync(cmdLog, { force: true });
        const [repeatRow] = convergeGitHost(policy, now + 60_000, over.home);
        assert.equal(repeatRow?.status, 'ok');
        assert.equal(repeatRow?.packed_refs, false);
        const repeatLogged = readFileSync(cmdLog, 'utf8').split('\n').filter(Boolean);
        assert.equal(repeatLogged.some(line => line.startsWith('pack-refs')), false);

        // 3. Edge: at threshold (5 <= 5) -> pack-refs does NOT run.
        const atThreshold = setupRepo(ctx.universeRoot, 'at-threshold', relPath, '0', 5);
        const [atRow] = convergeGitHost(policy, now, atThreshold.home);
        assert.equal(atRow?.status, 'ok');
        assert.equal(atRow?.packed_refs, false);

        // 4. Edge: gc.auto != 0 -> pack-refs does NOT run even when loose refs > threshold.
        const autoGc = setupRepo(ctx.universeRoot, 'auto-gc-enabled', relPath, '6700', 8);
        const [autoRow] = convergeGitHost(policy, now, autoGc.home);
        assert.equal(autoRow?.status, 'ok');
        assert.equal(autoRow?.packed_refs, false);

        // 5. Failure is not a success: if pack-refs fails, convergeGitHost returns status 'error'.
        const failing = setupRepo(ctx.universeRoot, 'pack-fails', relPath, '0', 8);
        installWrapper('if [ "$1" = pack-refs ]; then exit 1; fi');
        const [failRow] = convergeGitHost(policy, now, failing.home);
        assert.equal(failRow?.status, 'error');

        ctx.recorder.event('refs-pack-schedule', {
          packedRefs: overRow?.packed_refs,
          looseBefore: overRow?.loose_refs_before,
          looseAfter: overRow?.loose_refs_after,
          refCount: expectedRefs.length,
        });
        ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 1 });
        return { ok: true };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return simWorldFailure(message, message);
      } finally {
        process.env.PATH = savedPath;
      }
    },
  },
];
