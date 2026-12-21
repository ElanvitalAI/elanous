import { runGhCliWithResult } from '../../git-fs/gh-cli.js';
import { readRemoteUrl } from '../../git-fs/origin-url.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { GhGovernorRefusal, liveGhGovernorPolicy } from '../gh-governor/index.js';
import { currentRateWindow, liveRateLimitFetch } from '../gh-governor/rate-window.js';
import { readOpenPrSnapshot, readOpenPrSnapshotFile, sleepSync, type SnapshotTarget } from '../gh-governor/open-pr-snapshot.js';
import { readWorkPullPrs, type PrFactsState } from './stale-pr-facts.js';
import type { SharedOpenPr } from '../../pr-tool/census.js';

/**
 * Every open PR (all pages: creation order is not update order, so a fixed limit misses recently updated old PRs) —
 * GH-BUDGET-GOVERNOR: read from the shared open-PR snapshot (kit/gh-governor/open-pr-snapshot.ts · one refresher for every
 * seat) instead of each caller paging `gh api graphql` with body ⊕ files(first:100) per PR (11-28 20:0x: 56 such queries in
 * 295 s from 23 seat processes → GitHub's secondary limit). Rows keep the old shape: files = [{ path }].
 */
export function readAllOpenPrs(target: { readonly caller?: string; readonly cwd?: string; readonly args: readonly string[] }, timeoutMs?: number): unknown {
  const repo = target.args[0] === '--repo' ? target.args[1] : undefined;
  const policy = liveGhGovernorPolicy();
  if (!policy) throw new Error('gh-governor policy unreadable (graphs/policies/gh-governor.yaml) — open PR snapshot unavailable');
  const t: SnapshotTarget = { slug: repo ?? null, ...(target.cwd ? { cwd: target.cwd } : {}) };
  // GH-QUOTA-BURN-1204: this reader is the counter's refresher — GitHub's rate_limit (free) at most once per refresh_sec per host,
  // so the doors' HOLD / pacing gates read a current window without an extra call per gh call.
  if (timeoutMs === undefined && policy.rateWindow) { try { currentRateWindow(effectiveInstanceRoot(), Date.now(), policy.rateWindow, liveRateLimitFetch); } catch { /* advice only */ } }
  try {
    const snapshot = readOpenPrSnapshot(t, {
      stateRoot: effectiveInstanceRoot(), now: Date.now, policy, sleep: sleepSync,
      ...(timeoutMs === undefined ? {} : { timeoutMs, totalTimeoutMs: timeoutMs }),
      run: (args, opts) => runGhCliWithResult(args, target.caller ? { ...opts, caller: target.caller } : opts),
    });
    // A bounded work-pull must not turn missing or out-of-date PRs into permission to reassign.
    if (timeoutMs !== undefined && (snapshot.source === 'stale' || snapshot.skipped?.length)) {
      throw new Error('open PR snapshot is stale or incomplete');
    }
    return snapshot.prs;
  } catch (e) {
    if (e instanceof GhGovernorRefusal) throw e;
    throw new Error(`gh open PRs: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * WORK-NEXT-STALE-PR-SNAPSHOT-CLAIMABLE-ZERO — the work pull's open PRs with their freshness state (kit/work-pull/stale-pr-facts.ts):
 * a stale snapshot the governor serves is used; a failed read or a snapshot past stale_max_sec fails closed.
 * Never refreshes past `timeoutMs` (the pull's child budget). Other bounded callers keep readAllOpenPrs (stale = throw).
 */
export function readWorkPullOpenPrs(target: { readonly cwd?: string; readonly args: readonly string[] }, timeoutMs: number): { readonly prs: readonly unknown[]; readonly state: PrFactsState } {
  const repo = target.args[0] === '--repo' ? target.args[1] : undefined;
  const policy = liveGhGovernorPolicy();
  if (!policy) throw new Error('gh-governor policy unreadable (graphs/policies/gh-governor.yaml) — open PR snapshot unavailable');
  const t: SnapshotTarget = { slug: repo ?? null, ...(target.cwd ? { cwd: target.cwd } : {}) };
  const stateRoot = effectiveInstanceRoot();
  return readWorkPullPrs({
    read: () => readOpenPrSnapshot(t, { stateRoot, now: Date.now, policy, sleep: sleepSync, timeoutMs, totalTimeoutMs: timeoutMs, run: (args, opts) => runGhCliWithResult(args, opts) }),
    readFile: () => readOpenPrSnapshotFile(stateRoot, t),
    now: Date.now,
    unverifiedMaxSec: 0, // A failed governor read is not permission to claim from an older file.
  });
}

/** GH-QUOTA-BURN-1204: the PR census's open set (pr-tool/census.ts readOpenPrs `sharedOpenPrs`) = this shared snapshot —
 *  the repo of `cwd`, one GraphQL refresher per host, files cached per head — instead of REST list ⊕ per-PR REST file pages. */
export const snapshotOpenPrSource = (cwd?: string, timeoutMs?: number): readonly SharedOpenPr[] => {
  // The slug keys the snapshot file (open-prs-<owner>_<repo>.json — the one the land graph and `eln work next` share); a cwd
  // whose origin is not a GitHub URL keeps gh's own repo resolution (key «cwd»).
  const url = cwd ? readRemoteUrl(cwd) : null;
  const slug = url ? /github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/.exec(url.trim())?.[1] ?? null : null;
  return readAllOpenPrs({ ...(cwd ? { cwd } : {}), args: slug ? ['--repo', slug] : [] }, timeoutMs) as SharedOpenPr[];
};

/** Pages of the old paged GraphQL answer (pullRequests.nodes) → rows (files = nodes). Kept for recorded pages / tests. */
export function flattenOpenPrPages(pages: unknown): unknown[] {
  if (!Array.isArray(pages)) throw new Error('gh open PR pages: not an array');
  return pages.flatMap((page: any) => {
    const nodes = page?.data?.repository?.pullRequests?.nodes;
    if (!Array.isArray(nodes)) throw new Error('gh open PR page missing nodes');
    return nodes.map((pr: any) => ({ ...pr, files: pr.files?.nodes }));
  });
}
