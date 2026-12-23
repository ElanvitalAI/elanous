// REVIEW-BUDGET-STOPS-ONE-PR — a PR whose review rounds are used up does not wait for a review nobody will run.
// S: 12-23, #50847: the last FAIL was fixed on a new head. The admission waited for a verdict on that head, and the review door refused it
//    over the round cap. Neither side could move, so a person had to rule on it. 46 landed heads were held by the same cap.
// A: the door writes that it refused a head for budget. The admission lets that head pass once a post-check request is on file, unless the
//    PR touches a protected area. The door runs a post-check once, over the cap.
// 세 얼굴: 관측 = the review loop's line of unverified landed heads / 판단 근거 = the stop file, land-review-hold.yaml budget_spent /
//    수복과 인계 = no request on file, no pass; a request stays open until a review of that head is saved.
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ReviewStageEntry, ReviewLedgerProjection } from '../kit/stage-ledger/review.js';

/** The address that asks for the post-check. The ledger keeps who asked through every later row. */
export const POST_CHECK_ACTOR = 'REVIEW-BUDGET';
export interface BudgetStop { readonly pr: number; readonly head: string; readonly rounds: number; readonly why: string; readonly at: string }

const stopPath = (root: string, pr: number | string) => join(root, 'review-results', `review-budget-${pr}.json`);

/** The review door refused this head because the PR's rounds are used up. The newest refusal replaces the last one. */
export function writeBudgetStop(root: string, stop: BudgetStop): void {
  const path = stopPath(root, stop.pr), next = `${path}.${process.pid}.tmp`;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(next, `${JSON.stringify({ ...stop, head: stop.head.toLowerCase() })}\n`);
  renameSync(next, path);
}

/** The refusal of exactly this head. Unreadable, or of another head = none. */
export function readBudgetStop(root: string, pr: number, head: string): BudgetStop | null {
  try {
    const s = JSON.parse(readFileSync(stopPath(root, pr), 'utf8')) as BudgetStop;
    return s.pr === pr && s.head === head.toLowerCase() && Number.isSafeInteger(s.rounds) ? s : null;
  } catch { return null; }
}

/** An asked core review that no reviewer has finished: of a landed head, or of one that passed on a spent budget. */
export const isUnverified = (e: ReviewStageEntry): boolean => e.scope === 'core' && !e.reviewed;

/** May the door review this head once over the cap? Only for an open post-check of exactly this head that was never reviewed. */
export function postCheckHead(proj: Pick<ReviewLedgerProjection, 'list'>, pr: string, head: string, reviewedHeads: readonly string[], unreadable: boolean): string | undefined {
  if (unreadable || reviewedHeads.includes(head)) return undefined;
  return proj.list.some(e => String(e.pr) === pr && e.head.toLowerCase() === head && isUnverified(e)) ? head : undefined;
}

/** The named reason of a second review of a landed head (land-review-hold.yaml `landed_recheck`). */
export const LANDED_RECHECK = 'landed-head-recheck';

/** Was this head read again for that reason already? The mark is on the saved result, so a review without a verdict does not use it up.
 *  A result that cannot be read counts as used. */
export function landedRecheckUsed(root: string, pr: string, head: string): boolean {
  const dir = join(root, 'review-results'), tail = `-${pr}-${head.slice(0, 12)}`;
  try {
    return readdirSync(dir).filter(n => n.includes(tail) && n.endsWith('.json'))
      .some(n => (JSON.parse(readFileSync(join(dir, n), 'utf8')) as { capRelease?: unknown }).capRelease === LANDED_RECHECK);
  } catch { return true; }
}

/** The loop's line: how many landed heads are still unverified, and how many of them passed on a spent budget. A head that passed and has
 *  not landed yet is counted apart. `gone` = `<pr>@<head>` replaced before it landed · `landed` null = nobody can tell which landed. */
export function unverifiedLine(proj: Pick<ReviewLedgerProjection, 'list'>, landed: ((pr: number) => boolean) | null, gone: readonly string[] = []): string {
  // A PR lands on the head asked for last. An older head of it was replaced before the landing.
  const last = new Map<number, ReviewStageEntry>();
  for (const e of proj.list) if (e.requestedAt >= (last.get(e.pr)?.requestedAt ?? '')) last.set(e.pr, e);
  const open = proj.list.filter(e => isUnverified(e) && last.get(e.pr)!.head === e.head && !gone.includes(`${e.pr}@${e.head}`));
  if (!landed) return `확인 안 됨 ${open.length} (착지했는지 모름: main 목록을 읽지 못함)`;
  const on = open.filter(e => landed(e.pr));
  return `착지 뒤 확인 안 됨 ${on.length} (리뷰 횟수를 다 써서 지나간 것 ${on.filter(e => e.requestedBy === POST_CHECK_ACTOR).length}) · 아직 착지 전 ${open.length - on.length}`;
}
