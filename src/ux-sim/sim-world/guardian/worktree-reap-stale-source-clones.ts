import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { loadSourceWorktreePolicy, runSourceWorktreePass } from '../../../kit/reap/hygiene.js';
import type { SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORKTREE-REAP-STALE-SOURCE-CLONES',
  title: 'Guardian host pass saves stale producer commits and protects young, live, open PR, dirty and unrelated checkouts',
  async run(ctx) {
    const policy = loadSourceWorktreePolicy();
    const home = realpathSync(ctx.universeRoot);
    const stateRoot = join(home, 'config');
    const fixtures = policy.repositories.map((path, index) => {
      const repo = join(home, path);
      mkdirSync(dirname(repo), { recursive: true });
      const seed = join(home, `seed-${index}`);
      git(home, 'init', '--quiet', seed);
      git(seed, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '--allow-empty', '-m', 'base');
      git(seed, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '--allow-empty', '-m', 'tip');
      git(home, 'clone', '--quiet', ...(index ? ['--bare', '--depth', '1'] : []), pathToFileURL(seed).href, repo);
      const pattern = policy.producerPatterns[index ? 2 : 0]!;
      const add = (name: string, parent = 'HEAD'): string => {
        const tree = join(home, pattern.replaceAll('*', `${name}-${ctx.seed}`));
        mkdirSync(dirname(tree), { recursive: true });
        git(repo, 'worktree', 'add', '--quiet', '--detach', tree, parent);
        return tree;
      };
      const remove = add('old');
      writeFileSync(join(remove, 'recover'), `bundle-${ctx.seed}-${index}`);
      git(remove, 'add', 'recover');
      git(remove, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '-m', 'detached change');
      const live = add('live');
      const pr = add('pr');
      git(pr, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '--allow-empty', '-m', 'open PR');
      const dirty = add('dirty');
      writeFileSync(join(dirty, 'local-only'), 'uncommitted');
      const unrelated = join(home, `unrelated-${index}`);
      git(repo, 'worktree', 'add', '--quiet', '--detach', unrelated);
      return { remove, live, pr, dirty, unrelated, repo, add, head: git(remove, 'rev-parse', 'HEAD') };
    });
    const hourMs = 3_600_000;
    const old = Date.now();
    const nowMs = old + (policy.minAgeHours + 1) * hourMs;
    const young = fixtures.map(f => {
      const tree = f.add('young');
      const fakeNow = new Date(nowMs - hourMs);
      // Set both checkout and administrative timestamps to the recent side of the simulated clock.
      for (const file of [tree, ...['HEAD', 'index'].map(name => git(tree, 'rev-parse', '--path-format=absolute', '--git-path', name))]) {
        utimesSync(file, fakeNow, fakeNow);
      }
      return tree;
    });
    const host = 'sim-worker';
    const hqHost = 'sim-hq';
    const input = { home, stateRoot, host, hqHost, apply: true, nowMs, policy };
    const live = fixtures.map(f => join(f.live, 'nested'));
    const prHeads = new Set(fixtures.map(f => git(f.pr, 'rev-parse', 'HEAD')));
    const deps = { cwds: () => live, openHeads: () => prHeads };

    const unknown = runSourceWorktreePass(input, { ...deps, openHeads: () => { throw new Error('snapshot offline'); } });
    if (unknown.length !== fixtures.length || fixtures.some(f => !existsSync(f.remove))) {
      return { ok: false, diff: 'Unavailable PR inventory allowed a worktree to be removed' };
    }
    if (runSourceWorktreePass({ ...input, host: hqHost }, deps).length) {
      return { ok: false, diff: 'HQ entered the source clone cleanup pass' };
    }

    const runs = runSourceWorktreePass(input, deps);
    for (const f of fixtures) {
      const row = runs.find(r => r.repoGit === f.repo);
      if (!row || !('removed' in row) || row.removed.length !== 1 || row.removed[0] !== f.remove || existsSync(f.remove)) {
        return { ok: false, diff: `Expected one producer checkout removed from ${f.repo}. Observed ${JSON.stringify(row)}` };
      }
      const bundle = row.salvaged?.find(b => b.head === f.head);
      if (!bundle || git(f.repo, 'bundle', 'list-heads', bundle.bundle) !== `${f.head} HEAD`) {
        return { ok: false, diff: 'Removed checkout has no matching recovery bundle' };
      }
      const restored = join(home, `restored-${fixtures.indexOf(f)}`);
      mkdirSync(restored);
      git(restored, 'init', '--quiet');
      if (bundle.shallow) copyFileSync(bundle.shallow, join(restored, '.git', 'shallow'));
      git(restored, 'fetch', '--quiet', bundle.bundle, 'HEAD');
      if (!git(restored, 'show', 'FETCH_HEAD:recover').startsWith(`bundle-${ctx.seed}-`)) {
        return { ok: false, diff: 'Recovery bundle did not restore the detached commit' };
      }
      if ([f.live, f.pr, f.dirty, f.unrelated, ...young].some(path => !existsSync(path))) {
        return { ok: false, diff: 'A protected worktree was removed' };
      }
    }
    const rerun = runSourceWorktreePass(input, deps);
    return rerun.every(r => 'removed' in r && !r.removed.length)
      ? { ok: true }
      : { ok: false, diff: 'Repeated guardian pass removed a protected worktree' };
  },
}];
