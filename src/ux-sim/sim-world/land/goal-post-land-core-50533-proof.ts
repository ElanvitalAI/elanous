import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readLandTickSnapshot, resolveLandPrNow } from '../../../cli/land-graph-cli.js';
import { ghGovernorPolicyPath, parseGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { localGitLatestPath, readOpenPrSnapshot, type LocalGitRunner } from '../../../kit/gh-governor/open-pr-snapshot.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-50533-PROOF',
  title: 'Snapshot deadline releases the landing inventory',
  async run(ctx) {
    const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
    const target = { slug: 'sim/deadline' };
    let time = 1000;
    let expire = true;
    const run = (args: string[]) => {
      if (args[0] === 'pr') return { ok: true, exitCode: 0, stdout: JSON.stringify([{ number: 1, headRefOid: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', files: [] }]), stderr: '' };
      if (expire) time += 100;
      return { ok: true, exitCode: 0, stdout: JSON.stringify({ data: { repository: {} } }), stderr: '' };
    };
    const deps = { stateRoot: ctx.universeRoot, now: () => time, policy, run, sleep: () => {}, mergeHints: true, totalTimeoutMs: 100 };
    let timedOut = false;
    try { readOpenPrSnapshot(target, deps); } catch (e) { timedOut = e instanceof Error && e.message === 'open PR snapshot: total timeout'; }
    if (!timedOut) return { ok: false, diff: 'deadline was swallowed by merge hints' };
    expire = false;
    const retry = readOpenPrSnapshot(target, deps);
    if (retry.source !== 'fresh' || retry.prs.length !== 1) return { ok: false, diff: 'deadline did not release the snapshot lock for retry' };

    // An old clean hint must be re-assessed against the newly fetched main, not the previous main.
    const repo = join(ctx.universeRoot, 'repo'), stateRoot = join(ctx.universeRoot, 'land');
    mkdirSync(repo, { recursive: true });
    const landTarget = { root: repo, slug: 'sim/sync-order' }, main = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const statePath = localGitLatestPath(stateRoot, landTarget);
    mkdirSync(join(stateRoot, 'gh-governor'), { recursive: true });
    writeFileSync(statePath, JSON.stringify({ v: 1, slug: landTarget.slug, repo, mainRef: 'refs/remotes/origin/main', mainSha: 'cccccccccccccccccccccccccccccccccccccccc', prRefPrefix: 'refs/remotes/origin/pr', prHeads: { 1: head }, lastOkAt: 1000, lastTryAt: 1000, lastError: null, lastFailure: null, refreshes: 1, failures: 0 }));
    let fetched = false, mergeMain = '';
    const git: LocalGitRunner = (_repo, args) => {
      if (args[0] === 'fetch') { fetched = true; return { status: 0, stdout: '', stderr: '' }; }
      if (args[0] === 'rev-parse') return { status: 0, stdout: String(args.at(-1)).endsWith('/1') ? head : main, stderr: '' };
      if (args[0] === 'for-each-ref') return { status: 0, stdout: `${head} refs/remotes/origin/pr/1\n`, stderr: '' };
      if (args[0] === 'merge-tree') { mergeMain = String(args.at(-2)); return { status: 1, stdout: `${main}\nconflict.ts\n`, stderr: '' }; }
      if (args[0] === 'diff') return { status: 0, stdout: 'conflict.ts\n', stderr: '' };
      return { status: 1, stdout: '', stderr: 'unexpected git command' };
    };
    const list = () => ({ ok: true, exitCode: 0, stdout: JSON.stringify([{ number: 1, headRefOid: head, state: 'OPEN', baseRefName: 'main', files: [], mergeable: 'MERGEABLE' }]), stderr: '' });
    const tick = readLandTickSnapshot(stateRoot, {}, landTarget, { now: () => 1_000_000, git, run: list });
    if (!fetched || mergeMain !== 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' || tick.prs[0]?.headMove !== 'CONFLICTING' || tick.prs[0]?.mergeableNow)
      return { ok: false, diff: 'landing assessed before successful refresh of main' };
    mergeMain = '';
    const lookup = () => resolveLandPrNow(1, { repo: landTarget, stateRoot, policy, now: () => 1_000_000, git, snapshot: { fetchedAt: 1_000_000, prs: tick.openPrs } });
    if (lookup()?.headMove !== 'CONFLICTING' || mergeMain !== 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')
      return { ok: false, diff: 'single-PR landing assessment did not use the verified main commit' };
    const state = JSON.parse(readFileSync(statePath, 'utf8'));
    writeFileSync(statePath, JSON.stringify({ ...state, lastTryAt: 999_999, lastOkAt: 999_000, lastFailure: { at: 999_999, reason: 'timeout', retainedHeads: true } }));
    mergeMain = '';
    const retained = lookup();
    if (!retained || retained.headMove || retained.mergeableNow || mergeMain) return { ok: false, diff: 'retained heads authorized a merge assessment' };
    const failed = readLandTickSnapshot(join(ctx.universeRoot, 'failed'), {}, landTarget, { now: () => 1_000_000, git: () => ({ status: 1, stdout: '', stderr: 'offline' }), run: list });
    if (failed.prs[0]?.mergeableNow || failed.prs[0]?.headMove) return { ok: false, diff: 'failed synchronization supplied a merge assessment' };
    return { ok: true };
  },
}];
