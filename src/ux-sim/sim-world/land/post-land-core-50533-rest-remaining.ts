// POST-LAND-CORE-50533-REST-REMAINING — verify the delivered HEAD-MOVE-LOCAL-MERGE-HINTS path through the real entrance
// (readOpenPrSnapshot + resolveLandPrNow) against a real git repo and fake gh refusal in ctx.universeRoot.
// Changes: tests only — PR #50533 already delivered the local merge-hints behavior exercised here.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resolveLandPrNow } from '../../../cli/land-graph-cli.js';
import { ghGovernorPolicyPath, governorHome, parseGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { localGitLatestPath, readOpenPrSnapshot, sleepSync, type SnapshotDeps } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TARGET = { slug: 'sim/post-land-50533' };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'POST-LAND-CORE-50533-REST-REMAINING',
    title: 'POST-LAND-CORE-50533 remaining piece: local merge hints through real entrance',
    async run(ctx) {
      const root = join(ctx.universeRoot, `post-land-50533-${ctx.seed}`);
      const repo = join(root, 'repo');
      const stateRoot = join(root, 'state');
      mkdirSync(repo, { recursive: true });
      mkdirSync(governorHome(stateRoot), { recursive: true });

      const git = (...args: string[]): string => {
        const res = Bun.spawnSync(['git', ...args], { cwd: repo });
        if (res.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr.toString()}`);
        return res.stdout.toString().trim();
      };
      const commitFile = (file: string, content: string): string => {
        writeFileSync(join(repo, file), content);
        git('add', '.');
        git('commit', '-qm', file);
        return git('rev-parse', 'HEAD');
      };

      try {
        git('init', '-qb', 'main');
        git('config', 'user.email', 'sim@example.invalid');
        git('config', 'user.name', 'SimKit');
        const base = commitFile('a.ts', 'export const a = 0;\n');
        git('checkout', '-q', '--detach', base);
        const conflicting = commitFile('a.ts', 'export const a = 1;\n');
        git('checkout', '-q', '--detach', base);
        const clean = commitFile('b.ts', 'export const b = 1;\n');
        git('checkout', '-q', 'main');
        const mainSha = commitFile('a.ts', 'export const a = 2;\n');

        git('update-ref', 'refs/remotes/origin/main', mainSha);
        git('update-ref', 'refs/remotes/origin/pr/1', conflicting);
        git('update-ref', 'refs/remotes/origin/pr/2', clean);
        git('update-ref', 'refs/remotes/origin/pr/3', clean);

        const now = Date.parse('2026-12-26T00:00:00Z');
        writeFileSync(localGitLatestPath(stateRoot, TARGET), JSON.stringify({
          v: 1,
          slug: TARGET.slug,
          repo,
          mainRef: 'refs/remotes/origin/main',
          mainSha,
          prRefPrefix: 'refs/remotes/origin/pr',
          prHeads: { 1: conflicting, 2: clean, 3: clean },
          lastOkAt: now,
          lastTryAt: now,
          lastError: null,
          lastFailure: null,
          refreshes: 1,
          failures: 0,
        }));

        const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(resolve(import.meta.dir, '../../../..')), 'utf8'));
        const run: SnapshotDeps['run'] = args => args[0] === 'pr'
          ? {
              ok: true,
              exitCode: 0,
              stderr: '',
              stdout: JSON.stringify([
                { number: 1, headRefOid: conflicting, files: [{ path: 'a.ts' }] },
                { number: 2, headRefOid: clean, files: [{ path: 'b.ts' }] },
                { number: 3, headRefOid: conflicting, files: [{ path: 'a.ts' }] },
              ]),
            }
          : { ok: false, exitCode: 1, stdout: '', stderr: 'API rate limit exceeded' };

        const snap = readOpenPrSnapshot(TARGET, {
          stateRoot,
          now: () => now,
          policy,
          run,
          sleep: sleepSync,
          mergeHints: true,
        });
        const mergeableByPr = snap.prs.map(p => [p.number, p.mergeable]);
        assert.deepEqual(mergeableByPr, [[1, 'CONFLICTING'], [2, 'MERGEABLE'], [3, undefined]]);

        const staleRow = {
          number: 1,
          headRefOid: conflicting,
          baseRefName: 'main',
          isDraft: false,
          state: 'OPEN',
          title: 'sim',
          files: [{ path: 'a.ts' }],
          mergeable: 'MERGEABLE',
        };
        const resolvedConflict = resolveLandPrNow(1, {
          repo: { root: repo, slug: TARGET.slug },
          stateRoot,
          now: () => now,
          policy,
          snapshot: { fetchedAt: now, prs: [staleRow] },
        });
        assert.equal(resolvedConflict?.headMove, 'CONFLICTING');

        git('update-ref', 'refs/remotes/origin/pr/1', clean);
        const resolvedMoved = resolveLandPrNow(1, {
          repo: { root: repo, slug: TARGET.slug },
          stateRoot,
          now: () => now,
          policy,
          snapshot: { fetchedAt: now, prs: [staleRow] },
        });
        assert.equal(resolvedMoved?.head, clean);
        assert.equal(resolvedMoved?.mergeableNow, true);

        ctx.recorder.event('post-land-50533.rest-remaining', {
          mergeableByPr,
          resolvedConflictHeadMove: resolvedConflict?.headMove,
          resolvedMovedMergeableNow: resolvedMoved?.mergeableNow,
        });
        ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 1, costUsd: 0, timeMs: 1 });
        return { ok: true };
      } catch (e) {
        return simWorldFailure(String(e).slice(0, 300), JSON.stringify((e as { actual?: unknown }).actual));
      }
    },
  },
];
