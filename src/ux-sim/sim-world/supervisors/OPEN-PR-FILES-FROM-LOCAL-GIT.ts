// OPEN-PR-FILES-FROM-LOCAL-GIT (12-22): 32 open PRs whose GitHub file list ran past 100 (3000 where the change has 6) were paged from
// GitHub on every push, because no production reader named the local repository. Real git repository, the real snapshot reader.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ghGovernorPolicyPath, governorHome, parseGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { defaultLocalGitRunner, localGitLatestPath, readOpenPrSnapshot, sleepSync } from '../../../kit/gh-governor/open-pr-snapshot.js';
import type { SimWorldScenario } from '../types.js';

const T = { slug: 'acme/widget' };
const FIVE = ['a1.ts', 'a2.ts', 'a3.ts', 'a4.ts', 'a5.ts'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPEN-PR-FILES-FROM-LOCAL-GIT',
  title: 'A PR that GitHub lists with thousands of files is read from the synced local repository, with no page call',
  async run(ctx) {
    try {
      const repo = join(ctx.universeRoot, 'repo'); const root = join(ctx.universeRoot, 'state');
      mkdirSync(repo, { recursive: true }); mkdirSync(governorHome(root), { recursive: true });
      const git = (...a: string[]): string => {
        const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, encoding: 'utf8' });
        assert.equal(r.status, 0, r.stderr); return r.stdout.trim();
      };
      const commit = (file: string): string => { writeFileSync(join(repo, file), file); git('add', file); git('commit', '-qm', file); return git('rev-parse', 'HEAD'); };
      git('init', '-q', '-b', 'main'); commit('base.ts'); git('checkout', '-qb', 'pr'); commit('one.ts'); const head = commit('two.ts');
      git('checkout', '-qb', 'side', 'main'); const stacked = commit('side.ts'); git('checkout', '-q', 'main'); const main = commit('later.ts');
      git('update-ref', 'refs/remotes/origin/main', main);
      const synced = (at: number, lastError: string | null = null, slow = false): void => writeFileSync(localGitLatestPath(root, T), JSON.stringify({ v: 1, slug: T.slug, repo, mainRef: 'refs/remotes/origin/main', mainSha: main,
        prRefPrefix: 'refs/remotes/origin/pr', prHeads: { 7: head, 8: stacked }, lastOkAt: at, lastTryAt: at + Number(slow), lastError,
        lastFailure: slow ? { at: at + 1, reason: 'batch PR fetch timed out', retainedHeads: true } : null, refreshes: 1, failures: 0 }));

      // #49272 as it stood on 12-22: GitHub listed 3000 files, the change has 5, and goals waited for files it never touches.
      git('checkout', '-qb', 'p49272', 'main'); for (const f of FIVE) commit(f); const five = git('rev-parse', 'HEAD'); git('checkout', '-q', 'main');
      const calls: string[] = []; let now = Date.now(); synced(now);
      const many = Array.from({ length: 100 }, (_, i) => ({ path: `old/${i}.ts` }));
      const run = (args: string[]) => {
        const ok = (v: unknown) => ({ ok: true, exitCode: 0, stdout: typeof v === 'string' ? v : JSON.stringify(v), stderr: '' });
        if (args[0] === 'pr') return ok([{ number: 7, headRefOid: head, baseRefName: 'main' }, { number: 8, headRefOid: stacked, baseRefName: 'feature' }, { number: 49272, headRefOid: five, baseRefName: 'main' }]);
        if (args[1] === 'graphql') return ok({ data: { repository: { p7: { headRefOid: head, files: { nodes: many, pageInfo: { hasNextPage: true } } }, p8: { headRefOid: stacked, files: { nodes: many, pageInfo: { hasNextPage: true } } }, p49272: { headRefOid: five, files: { nodes: many, pageInfo: { hasNextPage: true } } } } } });
        calls.push(args[1]!); return ok(many.map(f => f.path).concat('old/100.ts').join('\n'));
      };
      const read = (over: object = {}) => readOpenPrSnapshot(T, { stateRoot: root, now: () => now, policy: parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8')), run, sleep: sleepSync, ...over })
        .prs.map(p => [p.number, p.files.length > 100 ? p.files.length : p.files.map(f => f.path)]);
      assert.deepEqual(read(), [[7, ['one.ts', 'two.ts']], [8, 101], [49272, FIVE]], 'the change itself, not GitHub\'s old merge base');
      assert.deepEqual(calls, ['repos/{owner}/{repo}/pulls/8/files?per_page=100'], 'only the PR on another base is paged');

      // The list GitHub's pages left in the cache before this fix is replaced on the next refresh.
      writeFileSync(join(governorHome(root), 'pr-files-acme_widget.json'), JSON.stringify({ [`7@${head}`]: Array.from({ length: 3000 }, (_, i) => `old/${i}.ts`), [`8@${stacked}`]: ['side.ts'], [`49272@${five}`]: Array.from({ length: 3000 }, (_, i) => `old/${i}.ts`) }));
      now += 3_600_000; synced(now);
      assert.deepEqual(read(), [[7, ['one.ts', 'two.ts']], [8, ['side.ts']], [49272, FIVE]], 'a cached 3000 is asked again');
      assert.equal(calls.length, 1, 'no page call');
      // main takes the PR's first commit: same PR head, another merge base, so a short git answer must be asked again too.
      git('merge', '-q', '--no-edit', `${head}~1`); git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD')); now += 3_600_000; synced(now);
      assert.deepEqual(read()[0], [7, ['two.ts']], 'a moved merge base is seen');

      // SAME-MERGE-BASE-SAME-FILES: main moves on without touching a PR: no PR is compared again. Main takes one of them in: that one is, alone.
      const seen: string[] = [], watched = (r: string, a: readonly string[], ms: number) => { if (a[0] === 'diff') seen.push(a.at(-1)!.split('...')[1]!); return defaultLocalGitRunner(r, a, ms); };
      const moveMain = (): void => { git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'main')); now += 3_600_000; synced(now); };
      commit('much-later.ts'); moveMain();
      assert.deepEqual(read({ git: watched }), [[7, ['two.ts']], [8, ['side.ts']], [49272, FIVE]], 'the lists stand'); assert.deepEqual(seen, [], 'nothing is compared again');
      git('merge', '-q', '--no-edit', `${five}~1`); moveMain();
      assert.deepEqual(read({ git: watched }), [[7, ['two.ts']], [8, ['side.ts']], [49272, ['a5.ts']]], 'a moved merge base is seen'); assert.deepEqual(seen, [five], 'only that PR');
      // A main that was rewritten says nothing about the lists: all are asked again.
      const kept = git('rev-parse', 'main'); git('update-ref', 'refs/heads/main', main); git('update-ref', 'refs/remotes/origin/main', main); now += 3_600_000; synced(now); seen.length = 0;
      assert.deepEqual(read({ git: watched }).map(p => (p[1] as string[]).length), [2, 1, 5], 'read against the main that is there'); assert.deepEqual(seen.sort(), [head, five].sort());
      git('update-ref', 'refs/heads/main', kept); moveMain(); read(); git('reset', '-q', '--hard'); git('checkout', '-q', '-B', 'was', `${head}~1`); git('branch', '-qf', 'main', kept); git('checkout', '-q', 'main');

      // A failed sync leaves main behind. Neither a cached local-git answer nor an unread head trusts the lagging main ref; GitHub answers.
      const cache = join(governorHome(root), 'pr-files-acme_widget.json');
      // Here origin's main has taken the whole PR in, and the local main ref does not know.
      git('merge', '-q', '--no-edit', head);
      now += 3_600_000; synced(now, 'fetch refused');
      assert.deepEqual(read()[0], [7, 101], 'a cached local-git answer falls back to GitHub when sync failed'); assert.equal(calls.length, 3, 'every long-cached PR paged');
      writeFileSync(cache, '{}'); now += 3_600_000; synced(now, 'fetch refused');
      assert.deepEqual(read()[0], [7, 101], 'a main ref left behind is not trusted'); assert.equal(calls.length, 6, 'every PR paged');
      // A fetch that ran out of time keeps the old main ref and still counts as fresh for land readers. It is not trusted here either.
      writeFileSync(cache, '{}'); now += 3_600_000; synced(now - 2, null, true);
      assert.deepEqual(read()[0], [7, 101], 'a main ref kept after a slow fetch is not trusted'); assert.equal(calls.length, 9, 'every PR paged again');

      // A slow git stays inside the reader's total limit, and is told how long it still has.
      writeFileSync(cache, JSON.stringify(Object.fromEntries([[`long:7@${head}`, ['two.ts']], [`8@${stacked}`, ['side.ts']], [`long:49272@${five}`, FIVE]]))); now += 3_600_000; synced(now);
      const waits: number[] = [];
      const slow = (_r: string, _a: readonly string[], ms: number) => { waits.push(ms); now += ms; return { status: null, stdout: '', stderr: 'timed out' }; };
      const before = now; try { read({ git: slow, totalTimeoutMs: 5_000 }); } catch { /* the limit may refuse the read */ }
      assert.ok(waits.length >= 1 && waits.every(ms => ms <= 5_000), `git waits ${waits}`); assert.ok(now - before <= 5_000, 'the total limit holds');
      ctx.recorder.event('files-local', { pages: calls.length });
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'open PR files', diff: String(error).replaceAll('\n', ' ') }; }
  },
}];
