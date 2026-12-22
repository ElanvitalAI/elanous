/**
 * JUDGE-POSTLAND-REVIEW-SUPPLY — the judge asks for the review its own waiting cells lack.
 *
 * S: 12-22 13:20 KST — of 572 waiting cells with a merged PR and read facts, 298 distinct PRs had never been reviewed, and 271 of
 *    those had no row at all in the review ledger. The review queue read «6 waiting».
 * C: land first, review after — but only the land train's fast lane files the post-land request. A PR merged any other way files
 *    none, and the `landed-review-core-request` lever sees only cells the last tick refused (a few), ten at a time, on a breach.
 * A: every tick, a waiting cell whose merged PR has no review that stands for the landed head gets ONE core request in the review
 *    ledger. Cells with nothing else missing come first, then by turns the newest PR and the longest wait. The number of open
 *    requests is capped (judging.yaml postland_review), so pre-landing reviews are not buried. What a signature needs is unchanged.
 * 세 얼굴: 관측 = the tick report `postLandReviews` / 판단 근거 = the PR facts ⊕ review ledger ⊕ judging.yaml / 수복과 인계 = a failed write or
 *          a full queue is asked again next tick · REVIEW-LOOP serves the request (judgeRequestWaits).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { liveJudgePorts } from '../elan-organ/self-levers-judge.js';
import { policiesDir, withOpsValues } from '../ops-values/reader.js';
import { JUDGE_REQUEST_SCOPES } from './waits.js';
import { projectReviewLedger } from '../stage-ledger/review.js';
import { liveReviewIo } from '../stage-ledger/review-live.js';
import { evidencePrRefs } from '../../release-loop/green-triage.js';
import { savedReviewAt } from '../requirement-judge/contract-review.js';
import { contractUnregisteredScenes } from '../requirement-judge/contract-evidence.js';
import type { CellIn, PrFacts } from '../../judge-butler/done-when.js';

export interface PostLandReviewPolicy { readonly openMax: number; readonly perTick: number }
export interface PostLandReviewAsk { readonly pr: number; readonly head: string; readonly cell: string }
export interface PostLandReviewPort {
  readonly policy: PostLandReviewPolicy;
  /** `<pr>@<head>` of the judge requests no reviewer has finished · null = ledger unreadable (nothing is asked). */
  open(): ReadonlySet<string> | null;
  request(ask: PostLandReviewAsk): 'new' | 'deduped' | 'failed';
}

/** No finished review of this PR, or only one of an older head that is a different change. A FAIL or an unproven fix is not this. */
const lacksReview = (f: PrFacts | undefined): f is PrFacts & { landedHead: string } =>
  !!f?.landedHead && f.reviewCoreClear !== true && !!f.reviewCarryWhy && !f.reviewSceneAbsent?.length;

/** Every ask, best first · pure. */
export function postLandReviewAsks(cells: readonly CellIn[], facts: ReadonlyMap<number, PrFacts>,
  unregistered: (cell: CellIn) => number = c => (c.contract ? contractUnregisteredScenes(c.contract, undefined, c.id).length : 0)): PostLandReviewAsk[] {
  const by = new Map<number, PostLandReviewAsk & { ready: boolean; since: string }>();
  for (const c of cells) {
    if (c.status !== 'yellow') continue;
    const lacking = evidencePrRefs(c.evidence ?? '').map(pr => facts.get(pr)).filter(lacksReview);
    if (!lacking.length) continue;
    const ready = unregistered(c) === 0, since = c.updatedAt ?? '';
    for (const f of lacking) {
      const had = by.get(f.pr);
      if (had && (had.ready || !ready)) continue;
      by.set(f.pr, { pr: f.pr, head: f.landedHead, cell: c.id, ready, since });
    }
  }
  const byTurns = (rows: Array<PostLandReviewAsk & { since: string }>) => {
    const newest = [...rows].sort((a, b) => b.pr - a.pr), oldest = [...rows].sort((a, b) => a.since.localeCompare(b.since) || a.pr - b.pr);
    return [...new Set(newest.flatMap((row, i) => [row, oldest[i]!]))];
  };
  const rows = [...by.values()];
  return [...byTurns(rows.filter(r => r.ready)), ...byTurns(rows.filter(r => !r.ready))].map(({ pr, head, cell }) => ({ pr, head, cell }));
}

/** File this tick's requests: at most `perTick`, never more than `openMax` open. */
export function supplyPostLandReviews(port: PostLandReviewPort, asks: readonly PostLandReviewAsk[]) {
  const open = port.open();
  if (!open) return { wanted: asks.length, open: null, asked: [], failed: 0 };
  const waiting = asks.filter(a => !open.has(`${a.pr}@${a.head}`));
  const room = Math.max(0, Math.min(port.policy.perTick, port.policy.openMax - open.size));
  const asked: string[] = []; let failed = 0;
  for (const a of waiting) {
    if (asked.length + failed >= room) break;
    const r = port.request(a);
    if (r === 'new') asked.push(`#${a.pr}@${a.head.slice(0, 12)} ${a.cell}`); else if (r === 'failed') failed++;
  }
  return { wanted: asks.length, open: open.size, asked, failed };
}

export function loadPostLandReviewPolicy(path: string = join(policiesDir(), 'judging.yaml')): PostLandReviewPolicy {
  const y = withOpsValues('judging.yaml', parse(readFileSync(path, 'utf8'))) as { postland_review?: { open_max?: unknown; per_tick?: unknown } } | null;
  const num = (n: unknown, name: string) => {
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1) throw new Error(`judging.yaml postland_review.${name} must be a positive integer`);
    return n;
  };
  return { openMax: num(y?.postland_review?.open_max, 'open_max'), perTick: num(y?.postland_review?.per_tick, 'per_tick') };
}

const OPEN = ['requested', 'assigned', 'running'];
export function livePostLandReviews(stateRoot: string): PostLandReviewPort {
  return {
    get policy() { return loadPostLandReviewPolicy(); },
    open() {
      const read = liveReviewIo(stateRoot)?.store.read();
      if (!read?.ok) return null;
      return new Set(projectReviewLedger(read.rows).list
        .filter(e => !!e.scope && JUDGE_REQUEST_SCOPES.includes(e.scope) && (OPEN.includes(e.state) || (e.state === 'result' && !e.reviewed)))
        // 12-22: 50 of 54 «requested» rows already had their review in the saved result file (the ledger row never moved on).
        .filter(e => !savedReviewAt(stateRoot, e.pr, e.head))
        .map(e => `${e.pr}@${e.head}`));
    },
    request: ask => liveJudgePorts(stateRoot).requestCoreReview(ask),
  };
}
