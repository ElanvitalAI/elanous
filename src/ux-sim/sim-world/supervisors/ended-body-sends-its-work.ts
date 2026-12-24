// ENDED-BODY-SENDS-ITS-WORK — a broken HQ answer cannot authorize deletion.
import { deepStrictEqual } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveHandWtAgeDeps, loadHandWtAgePolicy, runHandWtAge } from '../../../kit/reap/hand-wt-age.js';
import { originAsker } from '../../../kit/reap/origin-saved.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ENDED-BODY-SENDS-ITS-WORK',
  title: 'A broken HQ listing does not confirm work',
  async run(ctx) {
    const universe = realpathSync(ctx.universeRoot);
    const repo = join(universe, 'ended-body-origin-check');
    mkdirSync(repo, { recursive: true });
    try {
      const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      git('init', '-q');
      git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
      writeFileSync(join(repo, 'work.txt'), 'work\n');
      git('add', 'work.txt'); git('commit', '-qm', 'work');
      git('remote', 'add', 'origin', join(universe, 'hq.git'));
      const head = git('rev-parse', 'HEAD');
      const answer = (listing: string) => originAsker({ git: (args, cwd, timeout) => args[0] === 'ls-remote'
        ? { status: 0, stdout: listing, stderr: '' }
        : liveHandWtAgeDeps.git(args, cwd, timeout) }, 1000)(repo, [head]);
      const results = [answer(`${head}\trefs/heads/main\n`), answer(`${head}\trefs/heads/main\nbroken line\n`), answer('')];
      ctx.recorder.event('hq-listings', { results });
      deepStrictEqual(results, ['saved', 'unasked', 'unasked']);

      // Real cleanup, linked checkout and bare HQ; the ledger gate intentionally keeps the folder.
      const hq = join(universe, 'hq.git'), home = join(universe, 'home'), state = join(universe, 'state');
      const tree = join(home, 'fleet-work', 'batch', 'cell');
      mkdirSync(join(home, 'hands'), { recursive: true }); mkdirSync(join(home, 'fleet-work', 'batch'), { recursive: true });
      mkdirSync(join(state, 'agent-missions'), { recursive: true });
      git('init', '-q', '--bare', hq); git('push', '-q', 'origin', 'HEAD:refs/heads/main');
      git('worktree', 'add', '-q', '--detach', tree, 'HEAD');
      writeFileSync(join(tree, 'work.txt'), 'ended work\n');
      writeFileSync(join(state, 'agent-missions', 'one.json'), JSON.stringify({ cwd: tree, status: 'completed', updatedAt: new Date().toISOString() }));
      const shipped = loadHandWtAgePolicy(), policy = { ...shipped, saveEndedToOrigin: true };
      const deps = { ...liveHandWtAgeDeps, now: () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), freeMb: () => 50000, busyPaths: () => [] };
      const pass = () => runHandWtAge({ root: join(home, 'hands'), homeDir: home, stateRoot: state, policy, apply: true }, deps);
      // As shipped nothing is pushed: a token inside an ordinary file would pass the check of names.
      const quiet = runHandWtAge({ root: join(home, 'hands'), homeDir: home, stateRoot: state, policy: shipped, apply: true }, deps);
      deepStrictEqual([quiet.kept['fleet-checkout-dirty'], existsSync(tree), execFileSync('git', ['--git-dir', hq, 'for-each-ref', '--format=%(refname)'], { encoding: 'utf8' }).trim()], [1, true, 'refs/heads/main']);
      const first = pass();
      ctx.recorder.event('first-cleanup', { kept: first.kept });
      const refs = execFileSync('git', ['--git-dir', hq, 'for-each-ref', '--format=%(refname)', 'refs/elanous-resume/ended-body'], { encoding: 'utf8' }).trim().split('\n');
      deepStrictEqual([first.kept['mission-saved-awaiting-ledger'], existsSync(tree), refs.length], [1, true, 1]);
      deepStrictEqual(execFileSync('git', ['--git-dir', hq, 'show', `${refs[0]}:work.txt`], { encoding: 'utf8' }), 'ended work\n');
      const second = pass();
      deepStrictEqual([second.kept['mission-saved-awaiting-ledger'], execFileSync('git', ['--git-dir', hq, 'for-each-ref', '--format=%(refname)', 'refs/elanous-resume/ended-body'], { encoding: 'utf8' }).trim()], [1, refs[0]]);
      const realDeps = { ...deps, git: (args: readonly string[], cwd: string, timeout?: number, env?: Readonly<Record<string, string>>) => {
        if (args[0] === 'ls-remote' && args.includes('--refs')) return { status: 1, stdout: '' };
        return liveHandWtAgeDeps.git(args, cwd, timeout, env);
      } };
      const unconfirmed = runHandWtAge({ root: join(home, 'hands'), homeDir: home, stateRoot: state, policy, apply: true }, realDeps);
      deepStrictEqual([unconfirmed.kept['mission-save-unconfirmed'], existsSync(tree)], [1, true]);
      const busy = runHandWtAge({ root: join(home, 'hands'), homeDir: home, stateRoot: state, policy, apply: true }, { ...deps, busyPaths: () => [tree] });
      deepStrictEqual([busy.kept.busy, existsSync(tree)], [1, true]);
      writeFileSync(join(tree, '.env'), 'login\n');
      const blocked = pass();
      deepStrictEqual([blocked.kept['mission-login-or-key'], readFileSync(join(tree, '.env'), 'utf8')], [1, 'login\n']);
      rmSync(home, { recursive: true, force: true }); rmSync(state, { recursive: true, force: true }); rmSync(hq, { recursive: true, force: true });
    } finally { rmSync(repo, { recursive: true, force: true }); }
    return { ok: true };
  },
}];
