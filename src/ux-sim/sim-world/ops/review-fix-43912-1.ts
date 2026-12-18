import { strictEqual } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commonGitDirOf, resolveRepoRefSha } from '../../../git-fs/read-head.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-FIX-43912-1',
  title: 'Discover common Git directories in real repositories and worktrees',
  async run(ctx) {
    const root = ctx.universeRoot;
    const repo = join(root, 'checkout');
    const wt = join(root, 'linked');
    const bare = join(root, 'bare.git');
    const git = (...args: string[]) => {
      const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' }); // elanous-test-fixture
      if (result.status !== 0) throw new Error(`fixture git failed: ${result.stderr}`);
    };
    git('init', '-q', '-b', 'main', repo);
    git('-C', repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'fixture');
    git('-C', repo, 'worktree', 'add', '-q', '--detach', wt);
    git('init', '-q', '--bare', bare);
    const ref = 'refs/remotes/origin/main';
    const sha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    for (const dir of [join(repo, '.git'), bare]) {
      mkdirSync(join(dir, 'refs/remotes/origin'), { recursive: true });
      writeFileSync(join(dir, ref), `${sha}\n`);
    }
    for (const dir of [repo, wt]) {
      strictEqual(commonGitDirOf(dir), join(repo, '.git'));
      strictEqual(resolveRepoRefSha(dir, ref), 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    }
    strictEqual(commonGitDirOf(bare), bare);
    strictEqual(resolveRepoRefSha(bare, ref), 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    strictEqual(commonGitDirOf(root), null);
    strictEqual(resolveRepoRefSha(repo, 'refs/remotes/origin/missing'), null);
    ctx.recorder.event('git-context.discovered', { checkout: true, linked: true, bare: true, missing: null });
    return { ok: true };
  },
}];
