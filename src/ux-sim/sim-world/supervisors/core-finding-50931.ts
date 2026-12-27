// CORE-FINDING-50931: open-pr-snapshot must fall back to GitHub whenever local-git-latest is failed, stale,
// or retained after timeout — without serving or re-caching an outdated `long:` local file list.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ghGovernorPolicyPath, governorHome, parseGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { localGitLatestPath, readOpenPrSnapshot, sleepSync } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const T = { slug: 'acme/widget' };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CORE-FINDING-50931',
    title: 'open-pr-snapshot falls back to GitHub on failed or stale local git even with a cached long: file list',
    async run(ctx) {
      try {
        const repo = join(ctx.universeRoot, 'repo');
        const root = join(ctx.universeRoot, 'state');
        mkdirSync(repo, { recursive: true });
        mkdirSync(governorHome(root), { recursive: true });

        const git = (...args: string[]): string => {
          const r = spawnSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
            cwd: repo,
            encoding: 'utf8',
          });
          assert.equal(r.status, 0, r.stderr);
          return r.stdout.trim();
        };
        const commit = (file: string): string => {
          writeFileSync(join(repo, file), `${file}\n`);
          git('add', file);
          git('commit', '-qm', file);
          return git('rev-parse', 'HEAD');
        };

        git('init', '-q', '-b', 'main');
        commit('base.ts');

        git('checkout', '-qb', 'pr7', 'main');
        commit('one.ts');
        const head7 = commit('two.ts');

        git('checkout', '-qb', 'pr11', 'main');
        commit('s1.ts');
        const head11 = commit('s2.ts');

        git('checkout', '-qb', 'pr12', 'main');
        commit('t1.ts');
        const head12 = commit('t2.ts');

        git('checkout', '-qb', 'pr13', 'main');
        commit('c1.ts');
        const head13 = commit('c2.ts');

        git('checkout', '-q', 'main');
        const laggingMain = commit('later.ts');
        git('update-ref', 'refs/remotes/origin/main', laggingMain);

        const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
        const cachePath = join(governorHome(root), 'pr-files-acme_widget.json');
        const readCache = (): Record<string, string[]> => JSON.parse(readFileSync(cachePath, 'utf8')) as Record<string, string[]>;

        let now = 1_766_600_000_000;
        const synced = (at: number, lastError: string | null = null, retainedTimeout = false, mainSha = laggingMain): void => {
          writeFileSync(
            localGitLatestPath(root, T),
            JSON.stringify({
              v: 1,
              slug: T.slug,
              repo,
              mainRef: 'refs/remotes/origin/main',
              mainSha,
              prRefPrefix: 'refs/remotes/origin/pr',
              prHeads: { 7: head7, 11: head11, 12: head12, 13: head13 },
              lastOkAt: at,
              lastTryAt: at + Number(retainedTimeout),
              lastError,
              lastFailure: retainedTimeout ? { at: at + 1, reason: 'batch PR fetch timed out', retainedHeads: true } : null,
              refreshes: 1,
              failures: lastError ? 1 : 0,
            }),
          );
        };

        let listedPrs: Array<{ number: number; headRefOid: string; baseRefName: string }> = [];
        const ghFilesByPr: Record<number, { head: string; files: string[]; hasNextPage?: boolean }> = {};
        const ghRestFilesByPr: Record<number, string[]> = {};
        let gqlCalls = 0;
        const restCalls: string[] = [];

        const runGh = (args: string[]) => {
          const ok = (v: unknown) => ({ ok: true, exitCode: 0, stdout: typeof v === 'string' ? v : JSON.stringify(v), stderr: '' });
          if (args[0] === 'pr') return ok(listedPrs);
          if (args[1] === 'graphql') {
            gqlCalls++;
            const repository: Record<string, unknown> = {};
            for (const pr of listedPrs) {
              const entry = ghFilesByPr[pr.number];
              if (!entry) continue;
              repository[`p${pr.number}`] = {
                headRefOid: entry.head,
                changedFiles: entry.files.length,
                files: {
                  nodes: entry.files.map(path => ({ path })),
                  pageInfo: { hasNextPage: Boolean(entry.hasNextPage) },
                },
              };
            }
            return ok({ data: { repository } });
          }
          restCalls.push(args[1] ?? '');
          const match = /\/pulls\/(\d+)\/files/.exec(args[1] ?? '');
          const prNum = match ? Number(match[1]) : 0;
          return ok((ghRestFilesByPr[prNum] ?? []).join('\n'));
        };

        const read = () =>
          readOpenPrSnapshot(T, { stateRoot: root, now: () => now, policy, run: runGh, sleep: sleepSync }).prs.map(p => ({
            number: p.number,
            files: p.files.map(f => f.path),
          }));

        // Case A: failed refresh with PR head present locally, main lagging, and an existing `long:` cache hit.
        listedPrs = [{ number: 7, headRefOid: head7, baseRefName: 'main' }];
        synced(now);
        assert.deepEqual(read(), [{ number: 7, files: ['one.ts', 'two.ts'] }], 'fresh local git seeds warm long: cache');
        assert.equal(gqlCalls, 0, 'fresh local git avoids GraphQL files call');
        assert.deepEqual(readCache()[`long:7@${head7}`], ['one.ts', 'two.ts'], 'warm cache records local long: entry');

        // Upstream main absorbs head7~1 while refs/remotes/origin/main stays lagging after a failed refresh.
        git('merge', '-q', '--no-edit', `${head7}~1`);
        const upstreamMain7 = git('rev-parse', 'HEAD');
        assert.deepEqual(git('diff', '--name-only', `${laggingMain}...${head7}`).split('\n').filter(Boolean), ['one.ts', 'two.ts']);
        assert.deepEqual(git('diff', '--name-only', `${upstreamMain7}...${head7}`).split('\n').filter(Boolean), ['two.ts']);
        ghFilesByPr[7] = { head: head7, files: ['two.ts'] };

        now += 3_600_000;
        synced(now, 'fetch refused');
        assert.deepEqual(read(), [{ number: 7, files: ['two.ts'] }], 'failed refresh must fall back to GitHub instead of serving cached long: list');
        assert.equal(gqlCalls, 1, 'failed refresh must query GitHub GraphQL');
        const cacheAfterFail = readCache();
        assert.equal(`long:7@${head7}` in cacheAfterFail, false, 'failed refresh must not re-cache stale long: entry');
        assert.deepEqual(cacheAfterFail[`7@${head7}`], ['two.ts'], 'failed refresh caches GitHub-backed file list');
        assert.deepEqual(read(), [{ number: 7, files: ['two.ts'] }], 'repeated read keeps the recovered snapshot');
        assert.equal(gqlCalls, 1, 'repeated read does not fetch the files again');

        // Case B: stale local-git-latest (lastError=null, older than staleMaxSec) with an existing `long:` cache hit.
        listedPrs = [{ number: 11, headRefOid: head11, baseRefName: 'main' }];
        now += 3_600_000;
        synced(now);
        assert.deepEqual(read(), [{ number: 11, files: ['s1.ts', 's2.ts'] }], 'fresh local git seeds PR #11 long: cache');
        assert.equal(gqlCalls, 1, 'no GraphQL call during fresh local seed');

        ghFilesByPr[11] = { head: head11, files: ['s2.ts'] };
        now += (policy.localGitLatest.staleMaxSec + 60) * 1000;
        assert.deepEqual(read(), [{ number: 11, files: ['s2.ts'] }], 'stale local git must fall back to GitHub instead of serving cached long: list');
        assert.equal(gqlCalls, 2, 'stale local git must query GitHub GraphQL');
        const cacheAfterStale = readCache();
        assert.equal(`long:11@${head11}` in cacheAfterStale, false, 'stale local git must not re-cache stale long: entry');
        assert.deepEqual(cacheAfterStale[`11@${head11}`], ['s2.ts'], 'stale local git caches GitHub-backed file list');

        // Case C: retained-after-timeout local-git-latest with an existing `long:` cache hit.
        listedPrs = [{ number: 12, headRefOid: head12, baseRefName: 'main' }];
        now += 3_600_000;
        synced(now);
        assert.deepEqual(read(), [{ number: 12, files: ['t1.ts', 't2.ts'] }], 'fresh local git seeds PR #12 long: cache');
        assert.equal(gqlCalls, 2, 'no GraphQL call during PR #12 fresh seed');

        ghFilesByPr[12] = { head: head12, files: ['t2.ts'] };
        now += 3_600_000;
        synced(now - 2, null, true);
        assert.deepEqual(read(), [{ number: 12, files: ['t2.ts'] }], 'retained-after-timeout must fall back to GitHub instead of serving cached long: list');
        assert.equal(gqlCalls, 3, 'retained-after-timeout must query GitHub GraphQL');
        const cacheAfterRetained = readCache();
        assert.equal(`long:12@${head12}` in cacheAfterRetained, false, 'retained-after-timeout must not re-cache stale long: entry');
        assert.deepEqual(cacheAfterRetained[`12@${head12}`], ['t2.ts'], 'retained-after-timeout caches GitHub-backed file list');

        // Case D: failed refresh with >100-file REST fallback, then recovery once local git sync catches up.
        listedPrs = [{ number: 13, headRefOid: head13, baseRefName: 'main' }];
        now += 3_600_000;
        synced(now);
        assert.deepEqual(read(), [{ number: 13, files: ['c1.ts', 'c2.ts'] }], 'fresh local git seeds PR #13 long: cache');

        const gh101 = Array.from({ length: 101 }, (_, i) => `gh/${i}.ts`);
        ghFilesByPr[13] = { head: head13, files: gh101.slice(0, 100), hasNextPage: true };
        ghRestFilesByPr[13] = gh101;

        git('merge', '-q', '--no-edit', `${head13}~1`);
        const upstreamMain13 = git('rev-parse', 'HEAD');
        now += 3_600_000;
        synced(now, 'fetch refused');
        assert.deepEqual(read(), [{ number: 13, files: gh101 }], 'failed refresh with >100-file PR falls back to GitHub REST pages');
        assert.equal(gqlCalls, 4, 'GraphQL queried for PR #13');
        assert.deepEqual(restCalls, ['repos/{owner}/{repo}/pulls/13/files?per_page=100'], 'REST files paged for PR #13');
        const cacheAfterRest = readCache();
        assert.equal(`long:13@${head13}` in cacheAfterRest, false, 'REST fallback clears stale long: key');
        assert.equal(cacheAfterRest[`13@${head13}`]?.length, 101, 'REST fallback stores GitHub-backed >100-file list');

        // Recovery: local main ref catches up and sync succeeds -> replaces 101-file GitHub cache with exact local diff.
        git('update-ref', 'refs/remotes/origin/main', upstreamMain13);
        now += 3_600_000;
        synced(now, null, false, upstreamMain13);
        assert.deepEqual(read(), [{ number: 13, files: ['c2.ts'] }], 'recovered fresh local git replaces >100-file GitHub cache with current merge-base diff');
        assert.equal(gqlCalls, 4, 'recovery uses local git with no extra GraphQL call');
        assert.equal(restCalls.length, 1, 'recovery uses local git with no extra REST call');
        assert.deepEqual(readCache()[`long:13@${head13}`], ['c2.ts'], 'recovery re-establishes fresh long: cache');

        ctx.recorder.event('core-finding-50931', { gqlCalls, restCalls: restCalls.length });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(String(error instanceof Error ? error.message : error).replaceAll('\n', ' '), 'CORE-FINDING-50931');
      }
    },
  },
];
