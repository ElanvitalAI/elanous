/**
 * SMART-MERGE-SNAPSHOT-MISS — fallback PR head/branch resolution via `git ls-remote` when local-git-latest or the
 * shared open-PR snapshot is missing/stale/incomplete (0 GitHub API calls).
 *
 * When both snapshot and `git ls-remote` fail, records a structured failure row in the repair ledger
 * (`<stateRoot>/land-graph/repair-lane.jsonl`) so neither `eln land smart-merge` nor the repair lane fails silently.
 */
import { spawnSync } from 'node:child_process';
import { appendRepairRow, type RepairRow } from './repair-lane.js';

export type PrRefResolveSource = 'explicit' | 'snapshot' | 'git-ls-remote';
export type PrRefResolveFailureReason =
  | 'invalid-pr'
  | 'pr-ref-absent'
  | 'already-merged'
  | 'closed'
  | 'cross-repo'
  | 'no-matching-branch'
  | 'ambiguous-branch'
  | 'ls-remote-failed';

export interface PrRefResolveOk {
  readonly ok: true;
  readonly pr: number;
  readonly head: string;
  readonly branch: string;
  readonly state: 'OPEN';
  readonly source: PrRefResolveSource;
  readonly fallbackWhy?: string;
}

export interface PrRefResolveFail {
  readonly ok: false;
  readonly pr: number;
  readonly head?: string;
  readonly branch?: string;
  readonly state?: 'MERGED' | 'CLOSED' | 'UNKNOWN';
  readonly reason: PrRefResolveFailureReason;
  readonly why: string;
}

export type PrRefResolveResult = PrRefResolveOk | PrRefResolveFail;

export interface LsRemoteRun {
  readonly ok: boolean;
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export type LsRemoteRunner = (repo: string, args: readonly string[], timeoutMs: number) => LsRemoteRun;

export const defaultLsRemoteRunner: LsRemoteRunner = (repo, args, timeoutMs) => {
  const r = spawnSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024, // 출처: #41481 — refs/heads/* in active bare mirrors can exceed default 1 MiB stdout buffer.
  });
  return {
    ok: r.status === 0 && !r.error,
    status: r.status,
    stdout: r.stdout ?? '',
    stderr: r.error ? `${r.stderr ?? ''}${r.error.message}` : (r.stderr ?? ''),
  };
};

const sha40Re = /^[0-9a-f]{40}$/i;

export interface ParsedLsRemote {
  readonly prHead: string | null;
  readonly baseSha: string | null;
  readonly headsBySha: ReadonlyMap<string, readonly string[]>;
}

/** Pure parser for `git ls-remote` tab-separated `<sha>\t<ref>` output. */
export function parseLsRemoteRefs(stdout: string, pr: number, baseBranch = 'main'): ParsedLsRemote {
  const prRef = `refs/pull/${pr}/head`;
  const baseRef = `refs/heads/${baseBranch}`;
  let prHead: string | null = null;
  let baseSha: string | null = null;
  const headsBySha = new Map<string, string[]>();

  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const sep = line.indexOf('\t');
    if (sep <= 0) continue;
    const sha = line.slice(0, sep).trim().toLowerCase();
    const ref = line.slice(sep + 1).trim();
    if (!sha40Re.test(sha)) continue;
    if (ref === prRef) {
      prHead = sha;
      continue;
    }
    if (ref === baseRef) {
      baseSha = sha;
      continue;
    }
    if (ref.startsWith('refs/heads/')) {
      const branch = ref.slice('refs/heads/'.length);
      if (!branch || branch === baseBranch) continue;
      const list = headsBySha.get(sha);
      if (list) {
        if (!list.includes(branch)) list.push(branch);
      } else {
        headsBySha.set(sha, [branch]);
      }
    }
  }

  for (const list of headsBySha.values()) list.sort();
  return { prHead, baseSha, headsBySha };
}

function detectLandedLocally(
  repo: string,
  pr: number,
  head: string,
  mainRef: string,
  git: LsRemoteRunner,
  timeoutMs: number,
): { landed: boolean; basis?: 'ancestor' | 'squash-grep' } {
  const anc = git(repo, ['merge-base', '--is-ancestor', head, mainRef], timeoutMs);
  if (anc.ok) return { landed: true, basis: 'ancestor' };

  const needle = `(#${pr})`;
  const sq = git(repo, ['log', '-n', '5', '--format=%H\t%s', '--fixed-strings', '--grep', needle, mainRef], timeoutMs);
  if (sq.ok) {
    for (const line of sq.stdout.split('\n')) {
      const tab = line.indexOf('\t');
      if (tab <= 0) continue;
      const subject = line.slice(tab + 1).trim();
      if (subject.endsWith(needle)) return { landed: true, basis: 'squash-grep' };
    }
  }
  return { landed: false };
}

export interface ResolvePrViaLsRemoteOpts {
  readonly remote?: string;
  readonly baseBranch?: string;
  readonly mainRef?: string;
  readonly hintBranch?: string | null;
  readonly hintHead?: string | null;
  readonly timeoutMs?: number;
  readonly git?: LsRemoteRunner;
}

/**
 * Resolve one PR's live head SHA and same-repo branch via `git ls-remote` (0 GitHub API calls).
 *
 * 1) Fast path: when `hintBranch` is provided, query only `refs/pull/<pr>/head`, `refs/heads/<hintBranch>`,
 *    and `refs/heads/<baseBranch>` (3 refs instead of all heads).
 * 2) Full path: query `refs/pull/<pr>/head` and `refs/heads/*`, then match `prHead` against same-repo heads.
 * 3) Fail closed on absent PR ref, already-merged commit, fork/deleted branch (0 matches), or ambiguous branches.
 */
export function resolvePrViaLsRemote(repo: string, pr: number, opts: ResolvePrViaLsRemoteOpts = {}): PrRefResolveResult {
  if (!Number.isInteger(pr) || pr <= 0) {
    return { ok: false, pr, reason: 'invalid-pr', state: 'UNKNOWN', why: `invalid PR number: ${pr}` };
  }
  const remote = opts.remote ?? 'origin';
  const baseBranch = opts.baseBranch ?? 'main';
  const mainRef = opts.mainRef ?? `${remote}/${baseBranch}`;
  const timeoutMs = opts.timeoutMs ?? 30_000; // 출처: #41481 — single remote ref lookup bounded to 30 s.
  const git = opts.git ?? defaultLsRemoteRunner;
  const hintBranch = opts.hintBranch && opts.hintBranch !== baseBranch ? opts.hintBranch : null;
  const prRef = `refs/pull/${pr}/head`;

  const checkLanded = (head: string, branch?: string): PrRefResolveFail | null => {
    const landed = detectLandedLocally(repo, pr, head, mainRef, git, timeoutMs);
    if (!landed.landed) return null;
    return {
      ok: false,
      pr,
      head,
      ...(branch ? { branch } : {}),
      state: 'MERGED',
      reason: 'already-merged',
      why: `PR #${pr} (${head.slice(0, 12)}) already landed on ${mainRef} (${landed.basis})`,
    };
  };

  if (hintBranch) {
    const fast = git(repo, ['ls-remote', remote, prRef, `refs/heads/${hintBranch}`, `refs/heads/${baseBranch}`], timeoutMs);
    if (!fast.ok) {
      return {
        ok: false,
        pr,
        ...(opts.hintHead ? { head: opts.hintHead } : {}),
        branch: hintBranch,
        state: 'UNKNOWN',
        reason: 'ls-remote-failed',
        why: `git ls-remote ${remote} ${prRef} failed (rc=${fast.status}): ${fast.stderr.trim().slice(0, 200)}`,
      };
    }
    const parsedFast = parseLsRemoteRefs(fast.stdout, pr, baseBranch);
    if (!parsedFast.prHead) {
      return {
        ok: false,
        pr,
        ...(opts.hintHead ? { head: opts.hintHead } : {}),
        branch: hintBranch,
        state: 'UNKNOWN',
        reason: 'pr-ref-absent',
        why: `git ls-remote ${remote} ${prRef} returned no ref`,
      };
    }
    // A known same-repository branch may advance before GitHub updates the pull ref.
    // Only accept a proven fast-forward; an unavailable object or rewritten branch
    // must not silently select either head.
    const branchHead = [...parsedFast.headsBySha].find(([, branches]) => branches.includes(hintBranch))?.[0];
    if (branchHead && branchHead !== parsedFast.prHead) {
      const ancestor = git(repo, ['merge-base', '--is-ancestor', parsedFast.prHead, branchHead], timeoutMs);
      if (!ancestor.ok) return {
        ok: false, pr, head: branchHead, branch: hintBranch, state: 'UNKNOWN',
        reason: 'no-matching-branch', why: `pull-ref-diverged ${parsedFast.prHead.slice(0, 12)} ≠ ${branchHead.slice(0, 12)}`,
      };
      const merged = checkLanded(branchHead, hintBranch);
      if (merged) return merged;
      return { ok: true, pr, head: branchHead, branch: hintBranch, state: 'OPEN', source: 'git-ls-remote',
        fallbackWhy: `pull-ref-stale ${parsedFast.prHead.slice(0, 12)} ≠ ${branchHead.slice(0, 12)}` };
    }
    if (parsedFast.headsBySha.get(parsedFast.prHead)?.includes(hintBranch)) {
      const merged = checkLanded(parsedFast.prHead, hintBranch);
      if (merged) return merged;
      return { ok: true, pr, head: parsedFast.prHead, branch: hintBranch, state: 'OPEN', source: 'git-ls-remote' };
    }
  }

  const full = git(repo, ['ls-remote', remote, prRef, 'refs/heads/*'], timeoutMs);
  if (!full.ok) {
    return {
      ok: false,
      pr,
      ...(opts.hintHead ? { head: opts.hintHead } : {}),
      ...(hintBranch ? { branch: hintBranch } : {}),
      state: 'UNKNOWN',
      reason: 'ls-remote-failed',
      why: `git ls-remote ${remote} ${prRef} refs/heads/* failed (rc=${full.status}): ${full.stderr.trim().slice(0, 200)}`,
    };
  }

  const parsed = parseLsRemoteRefs(full.stdout, pr, baseBranch);
  if (!parsed.prHead) {
    return {
      ok: false,
      pr,
      ...(opts.hintHead ? { head: opts.hintHead } : {}),
      ...(hintBranch ? { branch: hintBranch } : {}),
      state: 'UNKNOWN',
      reason: 'pr-ref-absent',
      why: `git ls-remote ${remote} ${prRef} returned no ref`,
    };
  }

  const head = parsed.prHead;
  const merged = checkLanded(head);
  if (merged) return merged;

  const candidates = parsed.headsBySha.get(head) ?? [];
  if (candidates.length === 0) {
    if (parsed.baseSha && head === parsed.baseSha) {
      return {
        ok: false,
        pr,
        head,
        state: 'MERGED',
        reason: 'already-merged',
        why: `${prRef} (${head.slice(0, 12)}) matches ${remote}/${baseBranch} with no separate PR branch`,
      };
    }
    return {
      ok: false,
      pr,
      head,
      state: 'UNKNOWN',
      reason: 'no-matching-branch',
      why: `${prRef} (${head.slice(0, 12)}) matched no ${remote} refs/heads/* (fork PR, deleted branch, or branch moved)`,
    };
  }

  if (candidates.length === 1) {
    return { ok: true, pr, head, branch: candidates[0]!, state: 'OPEN', source: 'git-ls-remote' };
  }

  if (hintBranch && candidates.includes(hintBranch)) {
    return { ok: true, pr, head, branch: hintBranch, state: 'OPEN', source: 'git-ls-remote' };
  }

  return {
    ok: false,
    pr,
    head,
    state: 'UNKNOWN',
    reason: 'ambiguous-branch',
    why: `${prRef} (${head.slice(0, 12)}) matched multiple ${remote} branches (${candidates.slice(0, 4).join(', ')}) — pass --branch`,
  };
}

export interface SnapshotPrSummary {
  readonly head?: string;
  readonly headRef?: string;
  readonly state?: string;
  readonly crossRepo?: boolean;
}

export interface ResolveSmartMergeTargetOpts {
  readonly repo: string;
  readonly pr: number;
  readonly head?: string;
  readonly branch?: string;
  readonly stateRoot?: string;
  readonly caller?: string;
  readonly now?: () => Date;
  readonly snapshotLookup: () => SnapshotPrSummary | null;
  readonly staleHint?: () => SnapshotPrSummary | null;
  readonly lsRemote?: (pr: number, hintBranch?: string | null) => PrRefResolveResult;
  readonly recordFailure?: (row: RepairRow) => void;
}

function recordLookupFailure(opts: Pick<ResolveSmartMergeTargetOpts, 'stateRoot' | 'recordFailure' | 'now' | 'caller'>, fail: PrRefResolveFail, fallbackHead?: string): void {
  const row: RepairRow = {
    at: (opts.now ? opts.now() : new Date()).toISOString(),
    pr: fail.pr,
    head: fail.head ?? fallbackHead ?? 'unknown',
    result: 'failed',
    why: `[${opts.caller ?? 'smart-merge'}] pr-ref-resolve (${fail.reason}): ${fail.why}`.slice(0, 2000),
  };
  if (opts.recordFailure) {
    opts.recordFailure(row);
    return;
  }
  if (opts.stateRoot) {
    try { appendRepairRow(opts.stateRoot, row); } catch { /* fail-soft on ledger write */ }
  }
}

/**
 * Resolve head + branch for `eln land smart-merge <pr>`:
 * 1) Explicit `--head` + `--branch` → return immediately.
 * 2) Fresh snapshot (`resolveLandPrNow`) when both head & branch are present.
 * 3) On snapshot miss or missing branch/head → fallback to `git ls-remote origin refs/pull/<pr>/head` (+ `refs/heads/*`).
 * 4) Any failure is recorded in the repair ledger (`repair-lane.jsonl`) before returning so nothing fails silently.
 */
export function resolveSmartMergePrTarget(opts: ResolveSmartMergeTargetOpts): PrRefResolveResult {
  const pr = opts.pr;
  if (!Number.isInteger(pr) || pr <= 0) {
    const fail: PrRefResolveFail = { ok: false, pr, reason: 'invalid-pr', state: 'UNKNOWN', why: `invalid PR number: ${pr}` };
    recordLookupFailure(opts, fail, opts.head);
    return fail;
  }
  if (opts.head && opts.branch) {
    return { ok: true, pr, head: opts.head, branch: opts.branch, state: 'OPEN', source: 'explicit' };
  }

  let snap: SnapshotPrSummary | null = null;
  try { snap = opts.snapshotLookup(); } catch { snap = null; }

  if (snap) {
    if (snap.crossRepo) {
      const fail: PrRefResolveFail = {
        ok: false, pr, ...(snap.head ? { head: snap.head } : {}), ...(snap.headRef ? { branch: snap.headRef } : {}),
        reason: 'cross-repo', state: 'UNKNOWN', why: `#${pr} lives in a fork — smart-merge never pushes there`,
      };
      recordLookupFailure(opts, fail, opts.head);
      return fail;
    }
    if (snap.state && snap.state !== 'OPEN') {
      const reason: PrRefResolveFailureReason = snap.state === 'MERGED' ? 'already-merged' : 'closed';
      const state = snap.state === 'MERGED' ? 'MERGED' : 'CLOSED';
      const fail: PrRefResolveFail = {
        ok: false, pr, ...(snap.head ? { head: snap.head } : {}), ...(snap.headRef ? { branch: snap.headRef } : {}),
        reason, state, why: `#${pr} is ${snap.state}`,
      };
      recordLookupFailure(opts, fail, opts.head);
      return fail;
    }
    const resolvedHead = opts.head ?? snap.head;
    const resolvedBranch = opts.branch ?? snap.headRef;
    if (resolvedHead && resolvedBranch) {
      return { ok: true, pr, head: resolvedHead, branch: resolvedBranch, state: 'OPEN', source: 'snapshot' };
    }
  }

  let hint: SnapshotPrSummary | null = null;
  if (!snap && opts.staleHint) {
    try { hint = opts.staleHint(); } catch { hint = null; }
  }
  if (hint?.crossRepo) {
    const fail: PrRefResolveFail = {
      ok: false, pr, ...(hint.head ? { head: hint.head } : {}), ...(hint.headRef ? { branch: hint.headRef } : {}),
      reason: 'cross-repo', state: 'UNKNOWN', why: `#${pr} lives in a fork — smart-merge never pushes there`,
    };
    recordLookupFailure(opts, fail, opts.head);
    return fail;
  }

  const hintBranch = opts.branch ?? snap?.headRef ?? hint?.headRef ?? null;
  const fallbackWhy = !snap ? 'snapshot-miss' : !snap.headRef ? 'snapshot-missing-branch' : 'snapshot-missing-head';
  const via = opts.lsRemote
    ? opts.lsRemote(pr, hintBranch)
    : resolvePrViaLsRemote(opts.repo, pr, { hintBranch, hintHead: opts.head ?? snap?.head ?? hint?.head ?? null });

  if (via.ok) {
    return {
      ok: true,
      pr,
      head: opts.head ?? via.head,
      branch: opts.branch ?? via.branch,
      state: 'OPEN',
      source: 'git-ls-remote',
      fallbackWhy,
    };
  }

  const fail: PrRefResolveFail = {
    ...via,
    why: `${fallbackWhy} · ls-remote fallback failed (${via.reason}): ${via.why}`,
  };
  recordLookupFailure(opts, fail, opts.head ?? snap?.head ?? hint?.head);
  return fail;
}

export interface StillOpenFallbackOpts {
  readonly repo: string;
  readonly pr: number;
  readonly branch?: string;
  readonly head?: string;
  readonly stateRoot?: string;
  readonly caller?: string;
  readonly now?: () => Date;
  readonly snapshotState: () => string | null;
  readonly lsRemote?: (pr: number, hintBranch?: string | null) => PrRefResolveResult;
  readonly recordFailure?: (row: RepairRow) => void;
}

/**
 * `stillOpen` guard for repair-lane / autofix:
 * - Explicit snapshot `OPEN` → true · `MERGED`/`CLOSED` → false.
 * - Snapshot miss (`null`) → verify live via `git ls-remote refs/pull/<pr>/head` instead of silently returning `false`.
 * - Non-closed lookup failure is recorded to the repair ledger.
 */
export function isPrStillOpenWithLsRemoteFallback(opts: StillOpenFallbackOpts): boolean {
  let state: string | null = null;
  try { state = opts.snapshotState(); } catch { state = null; }
  if (state === 'OPEN') return true;
  if (state === 'MERGED' || state === 'CLOSED') return false;

  const via = opts.lsRemote
    ? opts.lsRemote(opts.pr, opts.branch ?? null)
    : resolvePrViaLsRemote(opts.repo, opts.pr, { hintBranch: opts.branch ?? null, hintHead: opts.head ?? null });
  if (via.ok && via.state === 'OPEN') return true;

  if (!via.ok && via.reason !== 'already-merged' && via.reason !== 'closed') {
    recordLookupFailure(
      { ...(opts.stateRoot ? { stateRoot: opts.stateRoot } : {}), ...(opts.recordFailure ? { recordFailure: opts.recordFailure } : {}), ...(opts.now ? { now: opts.now } : {}), caller: opts.caller ?? 'repair-lane:stillOpen' },
      { ...via, why: `stillOpen snapshot-miss · ls-remote failed (${via.reason}): ${via.why}` },
      opts.head,
    );
  }
  return false;
}
