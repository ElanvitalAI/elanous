import { comparePull, type PullKey, type PullPolicy } from '../work-pull/index.js';
import { prCellIds } from '../cell-busy/index.js';
import type { OpenPrRecord } from '../gh-governor/open-pr-snapshot.js';
import type { ReviewLedgerProjection } from '../stage-ledger/review.js';

/** Only exact, open GREEN heads. Use the board's shared order, oldest receipt first on ties. */
export function proactiveGreenWaits(prs: readonly OpenPrRecord[], cells: readonly PullKey[], policy: PullPolicy,
  rank: ReadonlyMap<string, number> | undefined, receiptAt: (pr: number, head: string) => number | undefined): ReviewWait[] {
  const board = new Map(cells.map(c => [c.id, c]));
  const compare = (a: PullKey, b: PullKey) => comparePull(a, b, policy, rank);
  const seen = new Set<number>();
  return prs.flatMap(pr => {
    if (pr.state !== 'OPEN' || pr.isDraft !== false || seen.has(pr.number)) return [];
    const at = receiptAt(pr.number, pr.headRefOid);
    if (at === undefined) return [];
    seen.add(pr.number);
    const key = [...prCellIds(pr)].map(id => board.get(id) ?? { id }).sort(compare)[0] ?? { id: '' };
    return [{ key, at, pr: pr.number, head: pr.headRefOid }];
  }).sort((a, b) => compare(a.key, b.key) || a.at - b.at || a.pr - b.pr)
    .map(({ pr, head, at }) => ({ pr, head, since: new Date(at).toISOString(), proactive: true }));
}

/** REVIEW-LOOP-SEES-EVERY-OPEN-PR (12-23 measured: 412 of 717 open PRs had no review of their head, 326 of them without a GREEN receipt,
 *  so no list named them; 9 were customer PC repairs). Open heads nobody asked about, `afterMin` after the PR opened: heads never tried
 *  first, then what a customer installs or opens, then the board's order (roster, then P0 to P2), oldest last of all. At most `max` of them, because each one is measured on every tick. */
export function openUnreviewedWaits(prs: readonly OpenPrRecord[], cells: readonly PullKey[], policy: PullPolicy,
  rank: ReadonlyMap<string, number> | undefined, o: { nowMs: number; afterMin: number; max: number; skip: (pr: OpenPrRecord) => boolean; tried: (pr: OpenPrRecord) => boolean; first: (pr: OpenPrRecord) => boolean }): ReviewWait[] {
  const board = new Map(cells.map(c => [c.id, c]));
  const compare = (a: PullKey, b: PullKey) => comparePull(a, b, policy, rank);
  const seen = new Set<number>();
  return prs.flatMap(pr => {
    const at = Date.parse(pr.createdAt ?? '');
    if (pr.state !== 'OPEN' || pr.isDraft !== false || seen.has(pr.number) || !(o.nowMs - at >= o.afterMin * 60_000) || o.skip(pr)) return [];
    seen.add(pr.number);
    const key = [...prCellIds(pr)].map(id => board.get(id) ?? { id }).sort(compare)[0] ?? { id: '' };
    return [{ key, at, tried: o.tried(pr) ? 1 : 0, later: o.first(pr) ? 0 : 1, pr: pr.number, head: pr.headRefOid }];
  }).sort((a, b) => a.tried - b.tried || a.later - b.later || compare(a.key, b.key) || a.at - b.at || a.pr - b.pr).slice(0, o.max)
    .map(({ pr, head, at }) => ({ pr, head, since: new Date(at).toISOString(), proactive: true, noReceipt: true }));
}

/** A PR the land graph holds at `review-required` (security-4 path · no clear review on this head) — or (JUD-KINGDOM-LOOP-TAKEOVER)
 *  a landed head the judge butler asked a security-only judgment for (`scope: security-4` · `cell` = the cell it judges). */
export interface ReviewWait { readonly proactive?: boolean; /** proactive without a GREEN receipt */ readonly noReceipt?: true; readonly pr: number; readonly head: string; readonly since: string; readonly scope?: string; readonly cell?: string; readonly trainRepo?: string; readonly trainAskedAt?: string; readonly unknownReread?: boolean
  /** REVIEW-LOOP-HOL-ROUND-CAP: a judge-butler request on a landed head (no open PR to rework) · absent = an open PR's wait. */
  readonly postLand?: true }

/** JUD-KINGDOM-LOOP-TAKEOVER: the judge butler's security-only requests in the ONE review ledger (scope security-4) that still need a
 *  review — requested, or a result that reviewed nothing (failed · overload: the loop's retry/overload rules bound them) — oldest first. */
/** JUDGE-BUTLER-ACT-BODY: the judge scopes the loop serves on a landed head — security-4 (security-only judgment) · core (an ordinary
 *  full review of a landed head whose cell waits on «r1 core review clear» — the butler's own lever on its greens breach). */
export const JUDGE_REQUEST_SCOPES: readonly string[] = ['security-4', 'core'];
export function judgeRequestWaits(proj: Pick<ReviewLedgerProjection, 'list'>): ReviewWait[] {
  return proj.list
    .filter(e => !!e.scope && JUDGE_REQUEST_SCOPES.includes(e.scope) && (e.state === 'requested' || (e.state === 'result' && !e.reviewed)))
    .map(e => ({ pr: e.pr, head: e.head, since: e.requestedAt, scope: e.scope!, postLand: true as const, ...(e.cell ? { cell: e.cell } : {}) }))
    .sort((a, b) => a.since.localeCompare(b.since) || a.pr - b.pr);
}

/** TRAIN-REVIEW-SELF-DISPATCH (12-06: the land train parked security-4 heads «review gave no verdict» 14×/h and nothing reviewed them —
 *  this loop read only the land graph's decision rows, the train never writes those): the train's requests in the ONE review ledger
 *  (via `land-train`) that still need a review — requested, or a result that reviewed nothing (the loop's retry/over-cap rules bound
 *  them) — only the head the train asked for last (a superseded head is never reviewed) and only within `maxAgeMin` of the train's last ask (a held head is re-asked every hold backoff). */
export function trainRequestWaits(proj: Pick<ReviewLedgerProjection, 'list'>, nowMs: number, maxAgeMin: number): ReviewWait[] {
  // TRAIN-REVIEW-ASK-ORDER: «asked by the train» and «when» come from the train's own ask rows (trainAskedAt) — never from the
  // entry's last writer or updatedAt (a review-loop result row changes both, and an older head's late result hid the newer ask).
  const train = proj.list.filter(e => typeof e.trainAskedAt === 'string');
  const lastAsked = new Map<number, { head: string; at: string }>();
  for (const e of train) { const cur = lastAsked.get(e.pr); if (!cur || e.trainAskedAt! > cur.at) lastAsked.set(e.pr, { head: e.head, at: e.trainAskedAt! }); }
  return train
    .filter(e => e.state === 'requested' || (e.state === 'result' && !e.reviewed))
    .filter(e => lastAsked.get(e.pr)?.head === e.head)
    .filter(e => { const t = Date.parse(e.trainAskedAt!); return Number.isFinite(t) && nowMs - t <= maxAgeMin * 60_000; })
    .map(e => ({ pr: e.pr, head: e.head, since: e.requestedAt, trainAskedAt: e.trainAskedAt!, ...(e.unknownReread ? { unknownReread: true } : {}), ...(e.trainRepo ? { trainRepo: e.trainRepo } : {}) }))
    .sort((a, b) => a.since.localeCompare(b.since) || a.pr - b.pr);
}

/** Land-graph waits ⊕ judge requests, one per PR×head (the land graph's row first — the same review serves both · a judge request on
 *  the same PR×head lends its scope/cell, so the run still carries the security-only instruction). */
export function mergeWaits(land: readonly ReviewWait[], judge: readonly ReviewWait[],
  sameIdentity?: (pr: number, oldHead: string, newHead: string, verdict?: string, repo?: string) => boolean): ReviewWait[] {
  const same = (a: ReviewWait, b: ReviewWait) => a.pr === b.pr && (a.head === b.head || sameIdentity?.(a.pr, a.head, b.head, undefined, b.trainRepo ?? a.trainRepo) === true);
  const merged = land.map(w => {
    const j = judge.find(candidate => same(candidate, w));
    return {
      ...w,
      ...(j?.scope ? { scope: j.scope, ...(j.cell ? { cell: j.cell } : {}) } : {}),
      // REVIEW-LOOP-CANDIDATES-MATCH-TRAIN-HOLD (#46492 r1 edge ①): a train ask answers only on ITS head (the head the train reads
      // back) — merged into a land wait of an equal-identity OLDER head it keeps the train's head, never the land row's stale one.
      ...(j?.trainAskedAt ? { trainAskedAt: j.trainAskedAt, ...(j.head !== w.head ? { head: j.head } : {}) } : {}),
      ...(j?.trainRepo ? { trainRepo: j.trainRepo } : {}),
      ...(j?.unknownReread ? { unknownReread: true } : {}),
    };
  });
  return [...merged, ...judge.filter(w => !land.some(candidate => same(w, candidate)))];
}

/** Every explicit wait fires before a proactive candidate. Inside each group, P0, then must-today, then a train head.
 *  Raise queued P0s, must-today PRs and exact heads requested by the train. The rest: a GREEN head that only waits for its second
 *  reading, then the other GREEN heads, then the other waits in their merge order. Readings after the landing get their places from `withLandedShare`. */
export function prioritizeWaits(waits: readonly ReviewWait[], priority: {
  p0: ReadonlySet<number> | null;
  trainAsked: ReadonlySet<string>;
  mustToday?: ReadonlySet<number>;
  green?: ReadonlySet<string>;
  secondReading?: ReadonlySet<string>;
}): ReviewWait[] {
  const band = (w: ReviewWait) => isAskedFirst(w, priority) ? priority.p0?.has(w.pr) ? 0 : priority.mustToday?.has(w.pr) ? 1 : 2
    : priority.secondReading?.has(`${w.pr}@${w.head}`) ? 3 : priority.green?.has(`${w.pr}@${w.head}`) ? 4 : 5;
  return [...waits].sort((a, b) => {
    const group = (a.proactive ? 1 : 0) - (b.proactive ? 1 : 0);
    const aBand = band(a);
    return group || aBand - band(b) || (aBand < 3 ? a.since.localeCompare(b.since) : 0);
  });
}

const isAskedFirst = (w: ReviewWait, p: Pick<Parameters<typeof prioritizeWaits>[1], 'p0' | 'mustToday' | 'trainAsked'>): boolean =>
  !!p.p0?.has(w.pr) || !!p.mustToday?.has(w.pr) || p.trainAsked.has(`${w.pr}@${w.head}`);

/** Of `oneIn` starts, one reads a PR that has already landed; the others go to open PRs. P0, must-today and train asks come before
 *  both and count as starts. A side with nothing left gives its places to the other. `startsSince` = starts since the last landed one,
 *  also those of earlier ticks. `started` says whether the wait just given really took a place (absent = it did), so a held wait
 *  spends no share. `oneIn` null = no share is set: the waits keep the order they came in. */
export function* withLandedShare(waits: readonly ReviewWait[], priority: Parameters<typeof prioritizeWaits>[1] & {
  landed: ReadonlySet<number>; oneIn: number | null; startsSince: number;
}, started: (w: ReviewWait) => boolean = () => true): Generator<ReviewWait> {
  const isLanded = (w: ReviewWait) => priority.landed.has(w.pr);
  const ordered = prioritizeWaits(waits, priority);
  if (priority.oneIn === null) { yield* ordered; return; }
  const first = ordered.filter(w => isAskedFirst(w, priority));
  const rest = ordered.filter(w => !isAskedFirst(w, priority));
  const landed = rest.filter(isLanded); const open = rest.filter(w => !isLanded(w));
  let since = priority.startsSince; let l = 0; let o = 0; let f = 0;
  while (f < first.length || l < landed.length || o < open.length) {
    const w = f < first.length ? first[f++]!
      : l < landed.length && (since >= priority.oneIn - 1 || o >= open.length) ? landed[l++]! : open[o++]!;
    yield w;
    if (started(w)) since = isLanded(w) ? 0 : since + 1;
  }
}

/** The land graph ledger rows → the PRs whose LATEST decision is review-required (same head), oldest wait first. */
export function reviewWaitsFromLedger(rows: ReadonlyArray<{ at?: string; pr?: number; head?: string; event?: string; cls?: string }>): ReviewWait[] {
  const latest = new Map<number, { at: string; head: string; cls: string }>();
  const since = new Map<string, string>();
  const landed = new Map<number, string>();
  for (const r of rows) {
    if (r.event === 'landed' && typeof r.pr === 'number' && typeof r.at === 'string') { landed.set(r.pr, r.at); continue; }
    if (r.event !== 'decision' || typeof r.pr !== 'number' || typeof r.head !== 'string' || typeof r.at !== 'string') continue;
    latest.set(r.pr, { at: r.at, head: r.head, cls: r.cls ?? '' });
    const k = `${r.pr}@${r.head}`;
    if (r.cls === 'review-required' && !since.has(k)) since.set(k, r.at);
  }
  // REVIEW-WAITING-STUCK-SPLIT: a PR the land graph recorded as landed after its last decision is merged — its pre-land review ask is
  // over (a post-land security review comes from the judge's own request, not from this row).
  return [...latest.entries()].filter(([pr, v]) => v.cls === 'review-required' && !((landed.get(pr) ?? '') >= v.at))
    .map(([pr, v]) => ({ pr, head: v.head, since: since.get(`${pr}@${v.head}`) ?? v.at }))
    .sort((a, b) => a.since.localeCompare(b.since) || a.pr - b.pr);
}

/** REVIEW-CAP-ZERO-1209 E3 (12-09 22:0x · #44540@cef71 reviewed 4× in 30 min: the land graph's last decision named the old head
 *  d379, the loop dispatched d379 every ~10 min, `self review` reviewed the current head each time). A wait whose head is a PR's
 *  recorded stale `old` head is keyed by the head that run reviewed (the PR's current head) · the land graph deciding on any other
 *  head drops the entry (returned `keep` = the entries still in force). Pure. */
export function rekeyStaleWaits<W extends { pr: number; head: string }>(waits: readonly W[], headNow: Readonly<Record<string, { old: string; now: string; at: string }>> | undefined):
  { waits: W[]; keep: Record<string, { old: string; now: string; at: string }> } {
  const keep: Record<string, { old: string; now: string; at: string }> = {};
  const out = waits.map(w => {
    const e = headNow?.[String(w.pr)];
    if (!e || !(w.head.startsWith(e.old) || e.old.startsWith(w.head))) return w;
    keep[String(w.pr)] = e;
    return { ...w, head: e.now };
  });
  return { waits: out, keep };
}

/** REVIEW-WAIT-FOR-HOST-ROOM: a PR that got a push while it waited is keyed by the head it has now, before a review starts
 *  (12-22 measured: 2 of the first 4 starts of the new build reviewed a head that was already replaced and recorded nothing).
 *  A PR absent from `heads`, one in another repository, or a judgment asked for a landed head keeps its head. A moved row that repeats
 *  a row on that head is dropped. */
export function onCurrentHeads<W extends ReviewWait>(waits: readonly W[], heads: ReadonlyMap<number, string> | null): W[] {
  if (!heads?.size) return [...waits];
  const movedTo = (w: W) => { const now = w.trainRepo || w.postLand ? undefined : heads.get(w.pr); return now && !now.startsWith(w.head) ? now : null; };
  const seen = new Set(waits.filter(w => !movedTo(w)).map(w => `${w.pr}@${w.head}`));
  return waits.flatMap(w => {
    const head = movedTo(w);
    if (!head) return [w];
    if (seen.has(`${w.pr}@${head}`)) return [];
    seen.add(`${w.pr}@${head}`);
    return [{ ...w, head }];
  });
}
