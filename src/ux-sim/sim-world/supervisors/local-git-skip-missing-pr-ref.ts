// LOCAL-GIT-SKIP-MISSING-PR-REF (12-15 00:08–00:44 KST): one open PR whose refs/pull/<N>/head the remote no longer served
// (#46436 · deleted head branch) made every batch fetch die «fatal: couldn't find remote ref» → heads frozen → 1200 s wall →
// every train read «pr unreadable» (24/24 queue lines · 0 lands). Scene: remote serves N PR refs and is missing 1 → the refresh
// drops the missing one with one warning, refreshes the N others (lastOkAt advances), and train intake reads them.
import { readFileSync } from 'node:fs';
import { resolveLandPrNow } from '../../../cli/land-graph-cli.js';
import { ghGovernorPolicyPath, parseGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { refreshLocalGitLatest, type LocalGitRunner, type OpenPrRecord } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { resolveCars } from '../../../land-graph/train/live.js';
import type { LandDeps } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

/** `missing` = PR numbers the remote has no refs/pull/<N>/head for · `otherFailure` = a PR-ref fetch fault that is NOT a missing ref. */
export async function runMissingPrRef(root: string, opts: { missing?: readonly number[]; otherFailure?: string } = {}) {
  const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
  const main = '1'.repeat(40);
  const oldHead = '2'.repeat(40);
  const newHead = '3'.repeat(40);
  const missing = new Set(opts.missing ?? [103]);
  const prNumbers = [101, 102, 103, 104];
  const prs: OpenPrRecord[] = prNumbers.map(number => ({
    number, headRefOid: newHead, headRefName: `feat/${number}`, baseRefName: 'main',
    state: 'OPEN', isDraft: false, files: [{ path: 'src/example.ts' }],
  }));
  const target = { slug: null, cwd: root };
  const repo = { root, slug: null };
  const now = Date.now();
  const localRefs = new Map<string, string>(prNumbers.map(n => [`refs/remotes/origin/pr/${n}`, oldHead]));
  const reads: LocalGitRunner = (_cwd, args) => {
    if (args[0] === 'rev-parse') return { status: 0, stdout: args.at(-1) === 'refs/remotes/origin/main' ? main : localRefs.get(args.at(-1)!) ?? '', stderr: '' };
    if (args[0] === 'for-each-ref') {
      return { status: 0, stdout: [...localRefs].map(([ref, sha]) => `${sha} ${ref}`).join('\n'), stderr: '' };
    }
    if (args[0] === 'diff') return { status: 0, stdout: 'src/example.ts', stderr: '' };
    // compare-and-swap delete (`update-ref -d <ref> <old>`): the refresher drops a missing PR's stale local ref
    if (args[0] === 'update-ref' && args[1] === '-d') {
      if (localRefs.get(args[2]!) !== args[3]) return { status: 1, stdout: '', stderr: 'cas mismatch' };
      localRefs.delete(args[2]!);
      return { status: 0, stdout: '', stderr: '' };
    }
    return { status: 1, stdout: '', stderr: '' };
  };
  // A good refresh 10 minutes ago (every PR ref then existed) — the heads it left are the old ones.
  const seeded = refreshLocalGitLatest(target, {
    stateRoot: root, repo: root, now: () => now - 10 * 60_000, policy, prNumbers, force: true, allOpen: true,
    git: (cwd, args, timeout) => args[0] === 'fetch' ? { status: 0, stdout: '', stderr: '' } : reads(cwd, args, timeout),
  });
  if (!seeded.ok) throw new Error(seeded.reason);
  const fetches: number[][] = [];
  const timeouts: number[] = [];
  let clock = now;
  // The remote: git aborts the whole fetch on the FIRST refspec whose source ref it cannot find (nothing is updated).
  const remoteGit: LocalGitRunner = (cwd, args, timeout) => {
    if (args[0] !== 'fetch') return reads(cwd, args, timeout);
    timeouts.push(timeout);
    clock += 125;
    const specs = args.filter(a => a.startsWith('+refs/pull/'));
    fetches.push(specs.map(s => Number(/refs\/pull\/(\d+)\//.exec(s)![1])));
    const absent = specs.find(s => missing.has(Number(/refs\/pull\/(\d+)\//.exec(s)![1])));
    if (absent) return { status: 128, stdout: '', stderr: `fatal: couldn't find remote ref ${absent.slice(1).split(':')[0]}\n` };
    if (opts.otherFailure && specs.length > 0) return { status: 128, stdout: '', stderr: opts.otherFailure };
    for (const s of specs) localRefs.set(s.split(':')[1]!, newHead);
    return { status: 0, stdout: '', stderr: '' };
  };
  const refreshed = refreshLocalGitLatest(target, { stateRoot: root, repo: root, now: () => clock, policy, prNumbers, allOpen: true, git: remoteGit });
  const prNow = (n: number, readAt = now) => resolveLandPrNow(n, {
    repo, stateRoot: root, now: () => readAt, policy, git: reads, snapshot: { fetchedAt: readAt, prs },
  });
  const d = { stateRoot: root, now: () => new Date(clock), prNow: async (n: number) => prNow(n), listPrs: async () => prs, receipt: () => null } as unknown as LandDeps;
  const paths = { seatState: root, repo: root, tools: root, stateRoot: root, ledgerFile: '', landLock: '', predictorFile: '', knowhowFile: '' };
  const intake = await resolveCars(prNumbers, paths, d, undefined, () => 'OPEN');
  // Past the old wall (stale_max_sec after the seeded success) the refreshed heads still answer — the refresh advanced lastOkAt.
  const pastOldWall = now - 10 * 60_000 + policy.localGitLatest.staleMaxSec * 1000 + 1;
  const heads = prNumbers.map(n => prNow(n, Math.max(now, pastOldWall))?.head ?? null);
  // r1 edge: every dropped PR's stale local ref is gone (readLocalPrHead → missing-ref) · every other PR's ref stays
  const missingLocalRef = prNumbers.every(n => localRefs.has(`refs/remotes/origin/pr/${n}`) !== missing.has(n));
  return { seeded, refreshed, fetches, timeouts, intake, heads, oldHead, newHead, now, prNumbers, missingLocalRef };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LOCAL-GIT-SKIP-MISSING-PR-REF-SUPERVISORS',
  title: 'One missing PR ref no longer freezes every PR head: the batch drops it and refreshes the rest',
  async run(ctx) {
    const r = await runMissingPrRef(ctx.universeRoot);
    const skipped = r.intake.skipped.filter(row => row.transient).map(row => row.pr);
    const newHead = '3333333333333333333333333333333333333333';
    ctx.recorder.event('local-git-missing-pr-ref', { fetches: r.fetches, timeouts: r.timeouts, heads: r.heads, skipped, missingPrs: r.refreshed.ok ? r.refreshed.missingPrs : null });
    const ok = r.refreshed.ok && r.refreshed.state.lastOkAt === r.now && r.refreshed.state.lastError === null
      && r.refreshed.missingPrs.join() === '103' && r.refreshed.state.prHeads['103'] === undefined
      // 103's own stale tip is never served (prHeads lacks it · its local ref is removed — a reader may still fall back to the snapshot)
      && [0, 1, 3].every(i => r.heads[i] === newHead) && r.heads[2] !== r.oldHead && r.missingLocalRef
      && r.fetches.map(batch => batch.join()).join('|') === '101,102,103,104|101,102,104'
      && r.timeouts.length === 2 && r.timeouts[0]! - r.timeouts[1]! === 125
      // only the PR whose ref is gone stays unreadable (transient) — the other three are judged on their receipts, not on a read
      && skipped.join() === '103';
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ fetches: r.fetches, timeouts: r.timeouts, heads: r.heads, skipped, state: r.refreshed.state.lastFailure }) };
  },
}];
