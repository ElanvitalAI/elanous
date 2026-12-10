// TRAIN-INFRA-OUTAGE-NOT-PR-STRIKE (P0 · owner TRAIN-MANAGER · co TC · OP 12-09 23:4x KST)
// S: 12-09 23:2x KST the HQ lost Wi-Fi/DNS. Every PR read failed at once («intake-skip: pr unreadable» · «Pull request commit could
//    not be verified»), and the loop breaker counted each failure as that PR's own repeated defect: loop-backoff 246 + 53 rows ·
//    loop-card 70 to TRAIN-MANAGER · strikes up to 7 (≈16 min backoff). GitHub came back; the backoffs did not → train.landed 0.
// A: an outage is one fact about the world, not N facts about N PRs —
//    · many transient read failures in ONE pick (or one train's verify) with nothing readable = an outage: no PR strike, no card,
//      one `train.infra-outage` row and one strike on the world subject `infra:github` (the breaker book is the memory · survives
//      a serve restart);
//    · the first pick that reads a PR again while `infra:github` is marked = recovered: every queued car whose backoff cause is a
//      transient read (pr unreadable · could not be verified) is released at once (`train.infra-recovered`), the mark is cleared.
// 세 얼굴: 관측 = train.infra-outage / train.infra-recovered rows · 판단 근거 = transient skips ≥ min_prs ∧ readable 0 ·
//          수복 = no strikes while down · release on the first readable pick.
import type { LoopBreaker } from '../no-spin/loop-breaker.js';

export const INFRA_SUBJECT = 'infra:github';
const TRANSIENT_CAUSE = /pr unreadable|could not be verified/i;

export interface OutageDeps {
  breaker?: LoopBreaker;
  ledger(row: Record<string, unknown>): void;
}

/** Pure: is this set of failures one outage? `transient` = PRs that failed a transient read · `readable` = PRs read fine in the same pass. */
// `minPrs` = graphs/policies/land-train.yaml verify.outage_min_prs (absent = never an outage · the old per-PR strike path).
export function isInfraOutage(transient: readonly number[], readable: number, minPrs: number | undefined): boolean {
  return minPrs !== undefined && readable === 0 && new Set(transient).size >= minPrs;
}

/** An outage seen: one row, the world subject marked, and the caller strikes no PR. */
export function noteOutage(deps: OutageDeps, prs: readonly number[], why: string, now: number, where: 'intake' | 'verify'): void {
  deps.breaker?.strike(INFRA_SUBJECT, 'outage', now);
  deps.ledger({ event: 'train.infra-outage', where, prs: [...new Set(prs)], why: why.slice(0, 160) });
}

/** A PR read fine: if an outage was marked, release every queued car held only by a transient-read backoff. Returns the released PRs. */
export function releaseAfterOutage(deps: OutageDeps, queued: readonly number[], now: number): number[] {
  const b = deps.breaker;
  if (!b?.get(INFRA_SUBJECT)) return [];
  const released: number[] = [];
  for (const pr of new Set(queued)) {
    const e = b.get(`car:${pr}`);
    if (!e || !TRANSIENT_CAUSE.test(e.cause)) continue;
    b.clear(`car:${pr}`);
    released.push(pr);
  }
  b.clear(INFRA_SUBJECT);
  deps.ledger({ event: 'train.infra-recovered', released, at_ms: now });
  return released;
}

/** Is this send-back / skip reason a transient read failure? */
export const isTransientRead = (why: string): boolean => TRANSIENT_CAUSE.test(why);
