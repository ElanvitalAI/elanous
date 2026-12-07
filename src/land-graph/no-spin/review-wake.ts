/**
 * LAND-GRAPH-NOSPIN-WAKE-ON-REVIEW (0.4.8) — a PR parked in nospin wait (`nospin.review-requested`) is woken and re-judged.
 *
 * S: 12-07 09:25Z — 173 `nospin.review-requested` rows, 19 PRs got a clearing review (WARN/PASS) after the mark and the land graph
 *    never decided on them again (#43702: marked on 70ed10e, now fcea069 + Terra WARN + pregate GREEN, not landed). The full tick
 *    re-decides through its cache fingerprint, but only when a full tick runs (≈20 min each, none for hours); the event-driven
 *    `redecideSinglePr` fired on repair / smart-merge / finisher pushes only — no event fired on «a review arrived» or «the head moved».
 * A: nospinWakes() — pure: for each PR whose latest decision is still `review-required` after a nospin mark, wake when
 *    (a) its CURRENT head has no decision row yet (head changed) or (b) a review result for its CURRENT head is newer than the last
 *    decision on that head. Same head with no newer review = stays suppressed (no spin). wakeNospin() re-decides each wake through
 *    redecideSinglePr (which appends the decision row that suppresses the next pass).
 * 세 얼굴: 관측 = decision rows `· event: nospin-wake-review|nospin-wake-head` · 판단 근거 = the ledger ⊕ review-results files ·
 *          수복과 인계 = redecideSinglePr (land when the gate admits it; otherwise the next actor named in `next`).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, type LandDeps, type LedgerRow, type PrInfo } from '../land-graph.js';
import { redecideSinglePr } from '../incremental-decide.js';

export interface ReviewResultMark {
  /** Head prefix in the file name (`pr-<N>-<hex>.json` → hex, usually 12 chars). */
  readonly headPrefix: string;
  /** When the review result was written (file mtime, ms). */
  readonly atMs: number;
  readonly verdict: string | null;
}

export type WakeReason = 'review' | 'head-changed';
export interface NospinWake {
  readonly pr: number;
  readonly head: string;
  readonly reason: WakeReason;
  readonly why: string;
}

const NAME = /^pr-(\d+)-([0-9a-f]{7,40})\.json$/;

/** Review result files by PR (`<reviewDir>/pr-<N>-<head>.json`) — names + mtime (+ verdict when readable). Unreadable dir = empty. */
export function readReviewResultMarks(reviewDir: string, only?: ReadonlySet<number>): Map<number, ReviewResultMark[]> {
  const out = new Map<number, ReviewResultMark[]>();
  let names: string[] = [];
  try { names = readdirSync(reviewDir); } catch { return out; }
  for (const name of names) {
    const m = NAME.exec(name);
    if (!m) continue;
    const pr = Number(m[1]);
    if (only && !only.has(pr)) continue;
    const p = join(reviewDir, name);
    let atMs: number;
    try { atMs = statSync(p).mtimeMs; } catch { continue; }
    let verdict: string | null = null;
    try {
      const j = JSON.parse(readFileSync(p, 'utf8')) as { verdict?: unknown; reviewed?: unknown };
      if (j.reviewed === false) continue; // a placeholder, not a review
      verdict = typeof j.verdict === 'string' ? j.verdict.toLowerCase() : null;
    } catch { /* name + mtime still mark that a review arrived */ }
    out.set(pr, [...(out.get(pr) ?? []), { headPrefix: m[2]!, atMs, verdict }]);
  }
  return out;
}

const ms = (at: string | undefined): number => { const t = Date.parse(at ?? ''); return Number.isFinite(t) ? t : 0; };

interface Parked { readonly mark: LedgerRow; readonly last: LedgerRow }
/** PRs in nospin wait — a `nospin.review-requested` mark, not landed, and the PR's latest decision (any head) is still
 *  `review-required` (a later class means another flow owns it). Pure · no PR lookups (callers narrow before reading PRs). */
export function nospinParked(rows: readonly LedgerRow[]): Map<number, Parked> {
  const marked = new Map<number, LedgerRow>();
  const lastDecision = new Map<number, LedgerRow>();
  const landed = new Set<number>();
  for (const r of rows) {
    if (r.event === 'nospin.review-requested') marked.set(r.pr, r);
    else if (r.event === 'decision') { if (ms(r.at) >= ms(lastDecision.get(r.pr)?.at)) lastDecision.set(r.pr, r); }
    else if (r.event === 'landed') landed.add(r.pr);
  }
  const out = new Map<number, Parked>();
  for (const [pr, mark] of marked) {
    const last = lastDecision.get(pr);
    if (!landed.has(pr) && last?.cls === 'review-required') out.set(pr, { mark, last });
  }
  return out;
}

/** PRs in nospin wait that must be re-judged now. Pure. `currentHead(pr)` = the PR's head now (null = closed / unknown → skip).
 *  head-changed = the current head is not the head of the PR's latest decision (covers A→B→A: an old decision on A does not
 *  suppress) · review = a review result for the current head newer than that latest decision. Otherwise suppressed (no spin). */
export function nospinWakes(input: {
  readonly rows: readonly LedgerRow[];
  readonly reviews: ReadonlyMap<number, readonly ReviewResultMark[]>;
  readonly currentHead: (pr: number) => string | null;
}): NospinWake[] {
  const wakes: NospinWake[] = [];
  for (const [pr, { mark, last }] of nospinParked(input.rows)) {
    const head = input.currentHead(pr);
    if (!head) continue;
    if (last.head !== head) {
      wakes.push({ pr, head, reason: 'head-changed', why: `head ${last.head.slice(0, 12)} → ${head.slice(0, 12)} since the last decision (${last.at} · nospin mark ${mark.at})` });
      continue;
    }
    const fresh = (input.reviews.get(pr) ?? []).filter(v => head.startsWith(v.headPrefix) && v.atMs > ms(last.at)).sort((a, b) => b.atMs - a.atMs)[0];
    if (fresh) wakes.push({ pr, head, reason: 'review', why: `review ${fresh.verdict ?? '?'} on ${head.slice(0, 12)} at ${new Date(fresh.atMs).toISOString()} after the last decision (${last.at})` });
  }
  return wakes.sort((a, b) => a.pr - b.pr);
}

export interface NospinWakeOutcome extends NospinWake { readonly action: string; readonly cls?: string }

/** Wake and re-judge every PR nospinWakes() names. `redecide` = redecideSinglePr bound to the deps. PR lookups only for parked PRs. */
export async function runNospinWake(o: {
  readonly rows: readonly LedgerRow[];
  readonly reviewDir: string;
  readonly prNow: (pr: number) => Promise<PrInfo | null>;
  readonly redecide: (pr: PrInfo, trigger: string) => { readonly action: string; readonly cls?: string };
}): Promise<NospinWakeOutcome[]> {
  const parked = new Set(nospinParked(o.rows).keys());
  const prs = new Map<number, PrInfo | null>();
  for (const n of parked) {
    try { prs.set(n, await o.prNow(n)); } catch { prs.set(n, null); }
  }
  const open = (n: number): PrInfo | null => { const p = prs.get(n); return p && p.state === 'OPEN' ? p : null; };
  const wakes = nospinWakes({ rows: o.rows, reviews: readReviewResultMarks(o.reviewDir, parked), currentHead: n => open(n)?.head ?? null });
  const out: NospinWakeOutcome[] = [];
  for (const w of wakes) {
    const pr = open(w.pr)!;
    try {
      const r = o.redecide(pr, `nospin-wake-${w.reason}`);
      out.push({ ...w, action: r.action, ...(r.cls ? { cls: r.cls } : {}) });
    } catch (e) { out.push({ ...w, action: 'error', why: `${w.why} · ${String(e).slice(0, 120)}` }); }
  }
  return out;
}

export type NospinWakeDeps = Parameters<typeof redecideSinglePr>[0] & Pick<LandDeps, 'prNow'>;
/** The one entry `eln land graph wake-nospin` and the review-waiver tick call: the land ledger → wakes → redecideSinglePr. */
export function wakeNospin(d: NospinWakeDeps, reviewDir: string, opts: { readonly now?: () => Date } = {}): Promise<NospinWakeOutcome[]> {
  return runNospinWake({
    rows: readLedger(d.stateRoot).filter(r => !!r.synthetic === !!d.synthetic),
    reviewDir,
    prNow: n => d.prNow(n),
    redecide: (pr, trigger) => redecideSinglePr(d, pr, { trigger, ...(opts.now ? { now: opts.now() } : {}) }),
  });
}
