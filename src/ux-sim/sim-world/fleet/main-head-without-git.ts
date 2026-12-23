// MAIN-HEAD-WITHOUT-GIT — 12-23 14:35: one conductor round started git 114 times, 1.7 s each, only to learn where main is.
// Fake device = a git repository with a worktree, and a git on PATH that writes down every start. Real code = gitAt.
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-HEAD-WITHOUT-GIT',
  title: 'the head of main is read a hundred times without one git start, and it is the head of now',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'), tree = join(ctx.universeRoot, 'tree'), bin = join(ctx.universeRoot, 'bin'), log = join(bin, 'starts');
    mkdirSync(repo, { recursive: true }); mkdirSync(bin);
    const git = (...a: string[]) => { const r = spawnSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...a], { cwd: repo, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
    git('init', '-q', '-b', 'main');
    const commit = (m: string) => { git('commit', '-q', '--allow-empty', '-m', m); return git('rev-parse', 'HEAD'); };
    const first = commit('one'), second = commit('two');
    git('update-ref', 'refs/remotes/origin/main', first);
    git('worktree', 'add', '-q', '--detach', tree);

    const real = Bun.which('git')!, path = process.env.PATH;
    writeFileSync(join(bin, 'git'), `#!/bin/sh\necho x >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
    const starts = () => existsSync(log) ? readFileSync(log, 'utf8').split('\n').length - 1 : 0;
    const main = (cwd: string) => { const r = gitAt(cwd)(['rev-parse', '--verify', 'origin/main^{commit}']); return r.status === 0 ? r.stdout.trim() : null; };
    process.env.PATH = `${bin}${delimiter}${path}`;
    try {
      // C1 · a hundred reads from the checkout and from a worktree start no git, and a moved main is seen by the next read
      for (let i = 0; i < 50; i++) assert.deepEqual([main(repo), main(tree)], [first, first]);
      spawnSync(real, ['update-ref', 'refs/remotes/origin/main', second], { cwd: repo });
      assert.deepEqual([main(repo), main(tree)], [second, second]);
      assert.equal(starts(), 0, `${starts()} git starts`);
      // C2 · where the file does not say it, git does: a packed ref, a branch of the same name, no such ref
      spawnSync(real, ['pack-refs', '--all'], { cwd: repo });
      assert.equal(main(tree), second);
      assert.equal(starts(), 1);
      spawnSync(real, ['update-ref', 'refs/remotes/origin/main', first], { cwd: repo });
      spawnSync(real, ['update-ref', 'refs/heads/origin/main', second], { cwd: repo });
      assert.equal(main(repo), second, 'git would name the branch');
      spawnSync(real, ['update-ref', '-d', 'refs/heads/origin/main'], { cwd: repo }); spawnSync(real, ['update-ref', '-d', 'refs/remotes/origin/main'], { cwd: repo });
      assert.equal(main(repo), null);
      ctx.recorder.event('main-head', { reads: 102, starts: starts() });
    } finally { process.env.PATH = path; }
    return { ok: true };
  },
}];
