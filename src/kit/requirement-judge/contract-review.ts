import { existsSync, readFileSync, statSync } from 'node:fs';
import { loadJudgeStandards } from '../judge-standards/index.js';
import { openCore, reviewScenePass, type ScenePass } from '../review-loop/proof.js';
import { stageLedgerPath, type StageRow } from '../stage-ledger/index.js';
import {
  fileReviewLedgerStore, projectReviewLedger, readJudgeReview, readLandReview, REVIEW_STAGE, reviewSubject,
  type ReviewLedgerProjection, type ReviewStageEntry,
} from '../stage-ledger/review.js';

/** JUDGE-REVIEW-CORE-POSTLAND-NEVER-CLEAR (12-13): the contract's review_core slot reads the CORE axis of a general review only.
 *  A general (non security-4) review never writes `securityClear` — pr-reviewer tells it «Omit securityClear (the security-4 check
 *  is post-land)» — so the ledger's disposition (coreProofSettled: coreClear ∧ securityClear) is `author-card` for every one of
 *  them (12-12~13: 694 of 694 results) and review_core never settled. Core clear here = no security finding ⊕ no open core
 *  finding ⊕ every fixed core finding's scene passes ⊕ (coreClear written, or a shipping verdict PASS/WARN). The security slot
 *  stays its own check (securityClear below · post-land advisory in the judge). */
export function generalReviewCoreClear(entry: ReviewStageEntry, passes?: ScenePass): boolean {
  if (entry.scope === 'security-4' || entry.securityFindings.length || entry.must.length) return false;
  if (!entry.findings) return entry.disposition === 'clear';
  if (entry.invalidFindings || openCore(entry).length) return false;
  const fixedCore = entry.findings.filter(f => f.class === 'core');
  if (fixedCore.length && !fixedCore.every(f => f.fixed === true && !!f.scene && passes?.(f.scene) === true)) return false;
  return entry.coreClear === true || ['pass', 'warn'].includes((entry.verdict ?? '').toLowerCase());
}

/** The review ledger rotates at 10 MB (review.jsonl → .1 → .2 · ~4 days under load): a PR reviewed before the last rotation has no
 *  entry in review.jsonl and its review_core could never settle. The rotated generations are read only for a subject the live file
 *  does not carry (a subject the live file has is complete there) · one projection per file version (mtime ⊕ size). */
const ROTATED_GENERATIONS = 2;
const rotatedMemo = new Map<string, { key: string; projection: ReviewLedgerProjection }>();
function rotatedProjection(path: string): ReviewLedgerProjection | null {
  if (!existsSync(path)) return null;
  try {
    const st = statSync(path);
    const key = `${st.mtimeMs}:${st.size}`;
    const hit = rotatedMemo.get(path);
    if (hit?.key === key) return hit.projection;
    const rows: StageRow[] = [];
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line) as StageRow;
        if (row && row.stage === REVIEW_STAGE && typeof row.subject === 'string') rows.push(row);
      } catch { /* a torn line in an archived generation is skipped — the live file stays strict */ }
    }
    const projection = projectReviewLedger(rows);
    rotatedMemo.set(path, { key, projection });
    return projection;
  } catch { return null; }
}

function projectionFor(stateRoot: string, live: ReviewLedgerProjection, subject: string): ReviewLedgerProjection {
  if (live.entries.has(subject)) return live;
  const path = stageLedgerPath(stateRoot, REVIEW_STAGE);
  for (let generation = 1; generation <= ROTATED_GENERATIONS; generation++) {
    const rotated = rotatedProjection(`${path}.${generation}`);
    if (rotated?.entries.has(subject)) return rotated;
  }
  return live;
}

export function contractReviewEvidence(stateRoot: string, pr: number, head: string) {
  const read = fileReviewLedgerStore(stateRoot).read();
  if (!read.ok) return { reviewCoreClear: false, securityClear: false, error: read.error ?? 'review ledger unreadable' };
  const projection = projectionFor(stateRoot, projectReviewLedger(read.rows), reviewSubject(pr, head));
  const review = readJudgeReview(projection, pr, head);
  const entry = projection.entries.get(reviewSubject(pr, head));
  const accepted = readLandReview(projection, pr, head);
  const finished = !!entry?.reviewed && !entry.failed && !entry.overload &&
    (entry.state === 'result' || entry.state === 'consumed');
  return {
    reviewCoreClear: !!review && finished && entry.scope !== 'security-4' && !!accepted && !review.must.length &&
      (review.disposition === 'clear' || generalReviewCoreClear(entry, reviewScenePass(pr, head))),
    securityClear: !!accepted && finished && entry.securityReviewed === true && !entry.securityFindings.length &&
      !!entry.verdict && loadJudgeStandards().security4.clearVerdicts.includes(entry.verdict.toLowerCase()),
  };
}
