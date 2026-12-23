// kit/stage-ledger/review-live — live wiring for REVIEW-STAGE-ONE-LEDGER (stage-ledger/review.jsonl).
// Connects the ONE review stage ledger to land-graph-cli, guardian stage-slots, liaison situation board,
// review-loop, and direct `eln self review` (slot + ledger door). Fail-open for read-only consumers when no ledger exists yet.
import { existsSync, statSync } from 'node:fs';
import { hostname, homedir } from 'node:os';
import { join } from 'node:path';
import { stageLedgerPath } from './index.js';
import {
  fileReviewLedgerStore, loadReviewStagePolicy, reviewGapLedgerPath, projectReviewLedger, readGuardianReviewActivity, readLandReview,
  readReviewQueueSummary, reviewSubject, REVIEW_STAGE, type GuardianReviewActivity, type ReviewIo, type ReviewQueueSummary,
  type ReviewSlotPort, type ReviewStagePolicy,
} from './review.js';

let cachedPolicy: { policy: ReviewStagePolicy | null; errors: string[] } | undefined;
export function liveReviewStagePolicy(): { policy: ReviewStagePolicy | null; errors: string[] } {
  return (cachedPolicy ??= loadReviewStagePolicy());
}

const pidAlive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; }
  catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
};

export function liveReviewIo(stateRoot: string, opts: { resultsDir?: string } = {}): ReviewIo | null {
  const { policy } = liveReviewStagePolicy();
  if (!policy) return null;
  return {
    store: fileReviewLedgerStore(stateRoot),
    policy,
    ...(opts.resultsDir ? { resultsDir: opts.resultsDir } : {}),
    pidAlive,
  };
}

// LAND-CAPACITY-AUTOSCALE ③: the land tick reads the review of every security-4 PR and fingerprints every PR's review per tick —
// one read ⊕ projection per ledger version (path · mtime · size), not one ~1 MB parse per PR.
let landProjection: { key: string; proj: ReturnType<typeof projectReviewLedger> } | null = null;
function landProjectionLive(stateRoot: string): ReturnType<typeof projectReviewLedger> | null {
  const path = stageLedgerPath(stateRoot, REVIEW_STAGE);
  let key: string;
  try { const st = statSync(path); key = `${path}:${st.mtimeMs}:${st.size}`; } catch { return null; }
  // REVIEW-LEDGER-WRITE-GAP-FU ②: the gap file is part of the ledger version (a new gap row changes the projection)
  try { const g = statSync(reviewGapLedgerPath(stateRoot)); key += `:${g.mtimeMs}:${g.size}`; } catch { /* no gap file */ }
  if (landProjection?.key === key) return landProjection.proj;
  const read = fileReviewLedgerStore(stateRoot).read();
  if (!read.ok) return null;
  landProjection = { key, proj: projectReviewLedger(read.rows) };
  return landProjection.proj;
}

/** Land graph live read from `<stateRoot>/stage-ledger/review.jsonl` (null when no ledger or no completed entry for PR×head). */
export function readLandReviewLive(
  stateRoot: string,
  pr: number,
  head: string,
  postLand = false,
): { readonly verdict: string; readonly securityFindings: readonly string[]; readonly mustFix?: readonly string[] } | null {
  const proj = landProjectionLive(stateRoot);
  if (!proj) return null;
  const review = readLandReview(proj, pr, head);
  // Admission may waive an ordinary legacy FAIL. Readback still owes its open functional findings.
  const entry = proj.entries.get(reviewSubject(pr, head));
  if (postLand && review && entry && !entry.findings && !entry.securityFindings.length && entry.must.length) {
    return { ...review, mustFix: entry.must };
  }
  return review;
}

/** The verdict of the last finished review of a head that is known by its first characters (a judge refusal prints 12 of them) · null = none. */
export function readReviewVerdictLive(stateRoot: string, pr: number, headStart: string): string | null {
  for (const e of landProjectionLive(stateRoot)?.entries.values() ?? []) if (e.pr === pr && e.head.startsWith(headStart)) return readLandReviewLive(stateRoot, pr, e.head)?.verdict ?? null;
  return null;
}

/** Guardian stage-slots live read from `<stateRoot>/stage-ledger/review.jsonl` (null when no ledger exists yet). */
export function readGuardianReviewActivityLive(
  stateRoot: string,
  sinceMs: number,
  nowMs: number = Date.now(),
  opts: { pidAlive?: (pid: number) => boolean } = {},
): GuardianReviewActivity | null {
  if (!existsSync(stageLedgerPath(stateRoot, REVIEW_STAGE))) return null;
  const read = fileReviewLedgerStore(stateRoot).read();
  if (!read.ok) return null;
  const staleMin = liveReviewStagePolicy().policy?.slot.staleMin ?? 15;
  return readGuardianReviewActivity(projectReviewLedger(read.rows), sinceMs, nowMs, { staleMin, pidAlive: opts.pidAlive ?? pidAlive });
}

/** Situation board (`SITUATION-REVIEW-QUEUE`) live read from `<stateRoot>/stage-ledger/review.jsonl`. */
export function readSituationReviewQueueLive(stateRoot: string, cap: number | null = null, nowMs: number = Date.now()): ReviewQueueSummary | null {
  if (!existsSync(stageLedgerPath(stateRoot, REVIEW_STAGE))) return null;
  const read = fileReviewLedgerStore(stateRoot).read();
  if (!read.ok) return null;
  const staleMin = liveReviewStagePolicy().policy?.slot.staleMin ?? 15;
  return readReviewQueueSummary(projectReviewLedger(read.rows), { nowMs, staleMin, cap, pidAlive });
}

/** Live ReviewSlotLedger port for direct `eln self review` calls when slot enforcement is configured. */
export function liveReviewSlotPort(opts: { slotRoot?: string; capOverride?: () => number | null } = {}): ReviewSlotPort {
  const { ReviewSlotLedger } = require('../../agent-substrate/review-runner-guard.js') as typeof import('../../agent-substrate/review-runner-guard.js');
  const root = opts.slotRoot ?? process.env.ELANOUS_REVIEW_SLOT_ROOT ?? join(homedir(), 'elanous-hq/seat-state/OP/review-acp-slots');
  const ledger = () => new ReviewSlotLedger({ root, capOverride: opts.capOverride, now: () => Date.now(), host: hostname(), pid: process.pid, pidAlive });
  return {
    acquire: (input) => ledger().acquire(input),
    release: (token, outcome) => { ledger().release(token, outcome); },
  };
}
