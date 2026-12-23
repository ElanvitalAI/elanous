import { loadReviewMixPolicy, ranOutOfTime, reviewFailureStreaks, type ReviewMixPolicy, type Reviewer } from './index.js';

// Repeated placements read the same ledger. Keep the incident in this universe and count each block once.
const reportedSupply = new Map<Reviewer, { root: string; last: number }>();
function reportSupplyBlock(stateRoot: string, reviewer: Reviewer, cause: string, last: number, now: number): void {
  const prior = reportedSupply.get(reviewer);
  if (prior?.root === stateRoot && prior.last === last) return;
  try {
    const { loadIncidentPolicy, readIncidents, raise } = require('../incident/index.js') as typeof import('../incident/index.js');
    const { policy } = loadIncidentPolicy();
    if (!policy) return;
    const io = { stateRoot, policy };
    const key = `review-supply:${reviewer}`;
    if (!readIncidents(io).some(i => i.key === key && Date.parse(i.detectedAt) >= last)) {
      const result = raise(io, { key, owner: 'GUARDIAN', by: 'REVIEW-LOOP',
        detail: `${reviewer} out of review mix · cause: ${cause}` }, new Date(now));
      if (result.outcome === 'refused') return;
    }
    reportedSupply.set(reviewer, { root: stateRoot, last });
  } catch { /* an incident ledger failure must never restore a blocked reviewer */ }
}

/** LAND-CAPACITY-AUTOSCALE ⑤: the review stage ledger's result rows (`stage-ledger/review.jsonl` · REVIEW-STAGE-ONE-LEDGER) → the
 *  reviewers out on a failure streak (policy blocked.failure_streak) · unreadable ledger / no rule → none (fail-open: the mix as is). */
export function liveReviewFailureBlocks(stateRoot: string, policy: ReviewMixPolicy = loadReviewMixPolicy(), now = Date.now()): Partial<Record<Reviewer, string>> {
  if (!policy.failureStreak) return {};
  try {
    const results = liveReviewerRuns(stateRoot, policy);
    return results ? reviewFailureStreaks(results, policy.failureStreak, now, undefined,
      (reviewer, cause, last) => reportSupplyBlock(stateRoot, reviewer, cause, last, now)) : {};
  } catch { return {}; }
}

/** The review ledger's finished runs, one row per run, each marked as the reviewer's own failure or the PR's. Unreadable ledger → null. */
export function liveReviewerRuns(stateRoot: string, policy: ReviewMixPolicy = loadReviewMixPolicy()): Parameters<typeof reviewFailureStreaks>[0] | null {
  const { fileReviewLedgerStore } = require('../stage-ledger/review.js') as typeof import('../stage-ledger/review.js');
  const read = fileReviewLedgerStore(stateRoot).read();
  if (!read.ok) return null;
  const seenRuns = new Set<string>();
  // A missing verdict still spends the PR retry budget. Only repeated silent runs affect supply.
  const exempt = policy.nonReviewerReasons?.filter(token => token !== 'no-verdict-line');
  return read.rows.flatMap((r) => {
    const row = r as unknown as { phase?: string; at?: string; reason?: unknown; meta?: { reviewer?: unknown; pr?: unknown; runId?: unknown; reviewed?: unknown; verdict?: unknown; failed?: unknown; overload?: unknown; refused?: unknown; failureReason?: unknown } };
    if (row.phase !== 'result' || typeof row.meta?.reviewer !== 'string') return [];
    const at = Date.parse(row.at ?? '');
    // REVIEW-REFUSAL-NOT-REVIEWER: `refused` rows ⊕ rows written before it whose reason already names a refusal class
    // REVIEW-DELTA-FAIL-BLAMES-REVIEWER: policy nonReviewerReasons (e.g. delta-assessment-incomplete/invalid) never blame the reviewer
    const metaReason = typeof row.meta.failureReason === 'string' && row.meta.failureReason.trim() !== '' ? row.meta.failureReason : '';
    const rowReason = typeof row.reason === 'string' && row.reason.trim() !== '' ? row.reason : '';
    const reason = metaReason || rowReason;
    if (typeof row.meta.runId === 'string' && row.meta.runId) {
      const key = `${row.meta.reviewer}|${row.meta.runId}`;
      if (seenRuns.has(key)) return [];
      seenRuns.add(key);
    }
    // A time limit is about this PR's size and the body's share of time. It moves this PR to another reviewer and never blocks the reviewer for all.
    const nonReviewer = matchesNonReviewerReason(reason, exempt) || ranOutOfTime(reason);
    const prSideMissing = !nonReviewer && matchesNonReviewerReason(reason, policy.nonReviewerReasons);
    const refused = typeof row.meta.refused === 'string' || (reason !== '' && REFUSAL_REASON_RE.test(reason)) || nonReviewer;
    return Number.isFinite(at) ? [{ reviewer: row.meta.reviewer, at, pr: Number(row.meta.pr), prSideMissing,
      failed: row.meta.failed === true && row.meta.reviewed !== true && !row.meta.verdict,
      overload: row.meta.overload === true, refused, reason }] : [];
  });
}

/** REVIEW-DELTA-FAIL-BLAMES-REVIEWER ①: the PR-side half of the rule — a non-reviewer failure (policy non_reviewer_reasons) never
 *  blames the reviewer, so the PR itself carries the bound: rows = the review ledger's result rows · the same PR ⊕ head failed for
 *  a non-reviewer reason `pr_head_retry_max` times → spent (the reason line) · fewer / no rule → null · head `*` = any head of
 *  the PR (an upper bound: the cheap pre-check before the head is read). Pure (sims · tests). */
export function prHeadRetrySpent(rows: ReadonlyArray<unknown>, pr: number, head: string, policy: Pick<ReviewMixPolicy, 'nonReviewerReasons' | 'nonReviewerReasonsAfterHeal' | 'prHeadRetryMax'>, extra: readonly string[] = []): string | null {
  const max = policy.prHeadRetryMax;
  if (!max || !policy.nonReviewerReasons?.length || !head) return null;
  const h = head.toLowerCase();
  // One run can be written by two writers (placement ⊕ the review loop's settle row): both carry the run's id (`runId` = slot
  // token or placement call ⊕ reviewer) → counted once. A row with no id (written before it) is its own run. Never a time
  // window: separate runs always count, however close (review r2–r4).
  const runs = new Map<string, string>();
  // Ledger append order keeps legacy pre-heal failures outside the budget even after the head heals.
  const healed = new Set<string>();
  const counts = (reason: string, resultHead: string) => {
    if (reason.endsWith(' [full-review-once]')) healed.add(resultHead);
    return matchesNonReviewerReason(reason, policy.nonReviewerReasons)
      && (healed.has(resultHead) || !matchesNonReviewerReason(reason, policy.nonReviewerReasonsAfterHeal));
  };
  let anon = 0;
  for (const r of rows) {
    const row = r as { phase?: string; reason?: unknown; meta?: { pr?: unknown; head?: unknown; reviewed?: unknown; failureReason?: unknown; runId?: unknown } };
    if (row.phase !== 'result' || Number(row.meta?.pr) !== pr || typeof row.meta?.head !== 'string' || (h !== '*' && row.meta.head.toLowerCase() !== h)) continue;
    if (row.meta.reviewed === true) continue;
    const reason = typeof row.meta.failureReason === 'string' && row.meta.failureReason.trim() ? row.meta.failureReason : typeof row.reason === 'string' ? row.reason : '';
    const resultHead = row.meta.head.toLowerCase();
    if (!counts(reason, resultHead)) continue;
    const id = typeof row.meta.runId === 'string' && row.meta.runId ? `${resultHead}|${row.meta.runId}` : `anon-${anon++}`;
    runs.set(id, reason.replace(/\s+/gu, ' ').trim());
  }
  const reasons = [...runs.values()];
  for (const reason of extra) if (counts(reason, h)) reasons.push(reason.replace(/\s+/gu, ' ').trim());
  if (reasons.length < max) return null;
  return `pr-head-retry-spent: #${pr} @${h === '*' ? 'any head' : h.slice(0, 12)} failed ${reasons.length}× for PR-side reasons (max ${max} · ${[...new Set(reasons)].slice(-3).join(' | ').slice(0, 240)}) — push a new head`;
}

/** The live reading of prHeadRetrySpent (the review stage ledger) · unreadable ledger → null (fail-open: the review runs). */
export function livePrHeadRetrySpent(stateRoot: string, pr: number, head: string, policy: ReviewMixPolicy = loadReviewMixPolicy(), extra: readonly string[] = []): string | null {
  if (!policy.prHeadRetryMax) return null;
  try {
    const { fileReviewLedgerStore } = require('../stage-ledger/review.js') as typeof import('../stage-ledger/review.js');
    const read = fileReviewLedgerStore(stateRoot).read();
    return read.ok ? prHeadRetrySpent(read.rows, pr, head, policy, extra) : null;
  } catch { return null; }
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** Policy-driven non-reviewer failure reason check: case-insensitive token boundary match (no accidental substring exemptions). */
export function matchesNonReviewerReason(reason: string, nonReviewerReasons: readonly string[] | undefined): boolean {
  if (!reason || !nonReviewerReasons?.length) return false;
  return nonReviewerReasons.some((token) => {
    const trimmed = token.trim();
    if (!trimmed) return false;
    return new RegExp(`(?:^|[^a-z0-9-])${escapeRegExp(trimmed)}(?:$|[^a-z0-9-])`, 'iu').test(reason);
  });
}

/** The `self review` refusal classes (PR state, not reviewer health) as they appear in a pre-`refused` row's failureReason. */
export const REFUSAL_REASON_RE = /\b(waiver-needed|delta-base-invalid|delta-diff-over-budget|main-merge-unknown|main-merge-resolution-unknown|pr-head-retry-spent)\b/u;
