// LAND-HAND-SYSTEM-COMPARE — the hand line's verdicts next to the system's, on the same head.
//
// S: system_share_pct moves 0 → 10 only on same-head evidence: the system's verdict and the hand line's outcome for the same PR@head.
// C: 12-22 13:41 measurement: 59 of 60 landings in an hour were hand landings, and none of those PRs ever had a row in the train
//    ledger. The two lines judged disjoint PRs, so the comparison count was structurally 0 and the share could never move.
// Q: how does each hand verdict get a system verdict for the same head, without ever making a hand landing wait?
// A: `eln land train hand-verdict` writes one `train.hand-verdict` row and submits the train's own cheap-check job for that PR@head
//    (the same job kind and params the train would submit, so a later train pass reuses it). The desk keeps the job after the PR
//    merges, so the system verdict arrives even when the hand line landed first. Registration is best effort: any failure is a
//    row with `registered: false` and the reason; the command never retries or waits. `eln land train compare` pairs the rows
//    with the system verdicts (a same-head red or the desk's complete pregate receipt; cheap-check green is not a full verdict).
// Faces: observe = `train.hand-verdict` rows ⊕ `eln land train compare` / decide = pairs · agreement · system-green-hand-red ·
//        hand-green-system-red / repair = an unregistered row names its reason; a pending pair turns into a pair when its job ends.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { HAND_COMPARE_BY, TERMINAL, type DeskStore, type JobKinds } from '../../kit/gate-desk/index.js';
import { headCompareVerdict, headVerdict, leaveSlow, validCheapReceipt } from '../../kit/gate-desk/cheap-check.js';

export type HandVerdict = 'green' | 'red';
export interface HandVerdictRow {
  readonly at: string; readonly submittedAt?: string; readonly event: 'train.hand-verdict'; readonly pr: number; readonly head: string; readonly verdict: HandVerdict;
  readonly source: string; readonly main: string | null; readonly registered: boolean; readonly sampled: boolean; readonly job?: string; readonly why?: string;
}

/** A verdict is compared when its PR number falls in the sample (fixed by PR number, so a PR is in or out for every head). The share of GREENs is
 *  the ledger value land-train.yaml#hand_compare_sample_pct; the hand line's REDs ask with 0 %. RED-COMPARE-SAYS-NOTHING (DIRECTOR 12-24 20:00):
 *  the check this door asks for is a cheap-check, whose GREEN is no full verdict, so a hand RED could never disagree: 546 of those checks in a day,
 *  three quarters of the comparison line, and no pair. `eln land train shadow` still picks REDs by hand. */
export const handSampled = (pr: number, samplePct: number): boolean => pr % 100 < samplePct;

const HEAD = /^[0-9a-f]{40}$/;

/** Submit the cheap-check job for PR@head on `main` (best effort) and return the ledger row. Never throws. */
export function registerHandVerdict(input: { pr: number; head: string; verdict: HandVerdict; source: string; main: string | null; now: Date; samplePct: number; verdictAt?: string },
  desk: () => { store: DeskStore; kinds: JobKinds; submit: typeof import('../../kit/gate-desk/index.js').submit }): HandVerdictRow {
  const base = {
    at: input.verdictAt ?? input.now.toISOString(),
    ...(input.verdictAt ? { submittedAt: input.now.toISOString() } : {}),
    event: 'train.hand-verdict' as const, pr: input.pr, head: input.head, verdict: input.verdict,
    source: input.source.slice(0, 80), main: input.main,
  };
  const sampled = handSampled(input.pr, input.samplePct);
  if (!sampled) return { ...base, sampled, registered: false, why: input.verdict === 'red' ? 'a hand RED is not compared' : `outside the green sample (${input.samplePct}%)` };
  if (!input.main || !HEAD.test(input.main)) return { ...base, sampled, registered: false, why: 'main unknown on this host' };
  try {
    const d = desk();
    // One system check per PR@head@main is enough for the comparison: reuse a pending job or a done job with a valid receipt.
    const all = d.store.list('cheap-check-'), known = all.find(j => j.kind === 'cheap-check'
      && j.params.pr === String(input.pr) && j.params.head === input.head && j.params.main === input.main
      && j.status !== 'cancelled' && j.status !== 'failed' && j.status !== 'lost'
      && (j.status !== 'done' || validCheapReceipt(j)));
    if (known) return { ...base, sampled, registered: true, job: known.key };
    const params: Record<string, string> = { pr: String(input.pr), head: input.head, main: input.main, protocol: 'preland-importers-v1',
      ...leaveSlow(all, all.filter(j => j.params.pr === String(input.pr) && j.params.head === input.head), input.now.getTime()) };
    const { job: first } = d.submit(d.store, d.kinds, { kind: 'cheap-check', by: HAND_COMPARE_BY, params }, input.now.getTime());
    const job = first.status === 'done' && !validCheapReceipt(first)
      ? d.submit(d.store, d.kinds, { kind: 'cheap-check', by: HAND_COMPARE_BY, params: { ...params, regate: `receipt-${first.attempt}` } }, input.now.getTime()).job
      : first;
    return { ...base, sampled, registered: true, job: job.key };
  } catch (e) {
    return { ...base, sampled, registered: false, why: (e instanceof Error ? e.message : String(e)).slice(0, 160) };
  }
}

export type CompareVerdict = 'green' | 'red' | 'unmeasured' | 'none';

/** Full pregate takes precedence over cheap checks. Pregate is keyed by PR and head, not main;
 * a red is still a rejection, while a green must explicitly measure the comparison's main. */
export function wholeDeskVerdict(store: DeskStore, pr: number, head: string, main?: string | null): CompareVerdict {
  const jobs = store.list('pregate-light-').filter(j => j.kind === 'pregate-light' && j.params.pr === String(pr) && j.params.head === head)
    .sort((a, b) => (b.submittedAt).localeCompare(a.submittedAt));
  if (!jobs.length) return headCompareVerdict(store, pr, head, main) === 'red' ? 'red' : 'none';
  const job = jobs[0]!;
  if (!TERMINAL.has(job.status)) return 'none';
  if (job.status !== 'done' || !job.result?.receiptPath) return 'unmeasured';
  try {
    const r = JSON.parse(readFileSync(job.result.receiptPath, 'utf8'));
    if (r.pr !== pr || r.head !== head || !Array.isArray(r.steps)) return 'unmeasured';
    if (r.status === 'RED' && job.result.rc === 1) return 'red';
    if (r.status === 'LIGHT_PASS_NOT_FULL_GATE' && job.result.rc === 0 && r.measuredMain === main) return 'green';
    return 'unmeasured';
  } catch { return 'unmeasured'; }
}
export interface ComparePair { readonly pr: number; readonly head: string; readonly hand: HandVerdict; readonly system: 'green' | 'red' }
export interface CompareReport {
  readonly handRows: number; readonly unsampled: number; readonly unregistered: number; readonly pending: number;
  readonly unmeasured: number; readonly unmeasuredPct: number | null;
  readonly pairs: number; readonly agree: number; readonly agreePct: number | null;
  readonly systemGreenHandRed: readonly ComparePair[]; readonly handGreenSystemRed: readonly ComparePair[];
}

/** Pure: pair each hand verdict (latest per PR@head@main) with the system's verdict for that exact head and main. */
export function compareHandSystem(rows: readonly Record<string, unknown>[], deskVerdict: (pr: number, head: string, main?: string | null) => CompareVerdict): CompareReport {
  const latestHand = new Map<string, HandVerdictRow>();
  const system = new Map<string, 'green' | 'red'>();
  const unmeasuredKeys = new Set<string>();
  for (const r of rows) {
    if (r.event === 'train.hand-verdict' && (r.verdict === 'green' || r.verdict === 'red') && typeof r.head === 'string') {
      const main = typeof r.main === 'string' && r.main ? r.main : '';
      latestHand.set(`${r.pr}@${r.head}@${main}`, r as unknown as HandVerdictRow);
    } else if ((r.event === 'individual.check' || r.event === 'train.shadow-verdict') && typeof r.main === 'string' && r.main) {
      const key = `${r.pr}@${r.head}@${r.main}`;
      if (r.verdict === 'green' || r.verdict === 'red') system.set(key, r.verdict);
      else if (r.verdict === 'unmeasured') unmeasuredKeys.add(key);
    }
  }
  const hand = new Map<string, HandVerdictRow>();
  let unregistered = 0, unsampled = 0;
  for (const [key, r] of latestHand) {
    if (r.sampled === false) { unsampled++; continue; }
    hand.set(key, r);
    if (r.registered === false) unregistered++;
  }
  const pairs: ComparePair[] = [];
  let pending = 0, unmeasured = 0;
  for (const [key, h] of hand) {
    const hasMain = typeof h.main === 'string' && h.main.length > 0;
    const sys = hasMain ? system.get(key) : undefined;
    const dv = hasMain ? deskVerdict(h.pr, h.head, h.main) : 'none';
    // A cheap ledger green cannot override a full rejection or a receipt still awaited.
    const verdict = sys === 'red' || dv === 'red' ? 'red' : dv;
    if (verdict === 'green' || verdict === 'red') pairs.push({ pr: h.pr, head: h.head, hand: h.verdict, system: verdict });
    else if (dv === 'unmeasured' || (hasMain && unmeasuredKeys.has(key))) unmeasured++;
    else pending++;
  }
  const agree = pairs.filter(p => p.hand === p.system).length;
  const finished = pairs.length + unmeasured;
  return {
    handRows: hand.size, unsampled, unregistered, pending, unmeasured,
    unmeasuredPct: finished ? Math.round((unmeasured / finished) * 1000) / 10 : null,
    pairs: pairs.length, agree,
    agreePct: pairs.length ? Math.round((agree / pairs.length) * 1000) / 10 : null,
    systemGreenHandRed: pairs.filter(p => p.system === 'green' && p.hand === 'red'),
    handGreenSystemRed: pairs.filter(p => p.system === 'red' && p.hand === 'green'),
  };
}

export const formatCompare = (r: CompareReport): string => [
  `hand verdicts ${r.handRows} compared (outside the green sample ${r.unsampled} · unregistered ${r.unregistered}) · same-head pairs ${r.pairs} · unmeasured ${r.unmeasured}${r.unmeasuredPct === null ? '' : ` (${r.unmeasuredPct}%)`} · pending ${r.pending}`,
  `agreement ${r.agreePct === null ? 'unmeasured (no pair yet)' : `${r.agree}/${r.pairs} = ${r.agreePct}%`}`,
  `system green · hand red: ${r.systemGreenHandRed.length}${r.systemGreenHandRed.length ? ` — ${r.systemGreenHandRed.map(p => `#${p.pr}@${p.head.slice(0, 12)}`).join(' ')}` : ''}`,
  `hand green · system red: ${r.handGreenSystemRed.length}${r.handGreenSystemRed.length ? ` — ${r.handGreenSystemRed.map(p => `#${p.pr}@${p.head.slice(0, 12)}`).join(' ')}` : ''}`,
].join('\n');

export interface ShadowRemeasureReport {
  readonly picked: number; readonly submitted: number; readonly green: number; readonly red: number;
  readonly skippedNoMain: number; readonly skippedAlreadyMeasured: number; readonly skippedActive: number;
  readonly rows: readonly HandVerdictRow[];
}

/** Bounded shadow re-measure: pick recent hand verdicts (last `hours`, newest first, both GREEN and RED with RED required)
 *  and submit cheap-check jobs on the hand verdict's exact `main` through `registerHandVerdict` (never lands). */
export function shadowRemeasure(
  rows: readonly Record<string, unknown>[],
  opts: { count: number; hours?: number; now?: Date },
  desk: () => { store: DeskStore; kinds: JobKinds; submit: typeof import('../../kit/gate-desk/index.js').submit },
): ShadowRemeasureReport {
  const now = opts.now ?? new Date();
  const hours = opts.hours ?? 6;
  const sinceMs = now.getTime() - hours * 3_600_000;
  const count = Math.max(0, Math.floor(opts.count));
  const measured = new Set<string>();
  const latest = new Map<string, HandVerdictRow & { atMs: number }>();
  for (const r of rows) {
    if ((r.event === 'individual.check' || r.event === 'train.shadow-verdict') && (r.verdict === 'green' || r.verdict === 'red')
      && typeof r.main === 'string' && HEAD.test(r.main)) {
      measured.add(`${r.pr}@${r.head}@${r.main}`);
    } else if (r.event === 'train.hand-verdict' && typeof r.pr === 'number' && Number.isInteger(r.pr) && r.pr > 0
      && typeof r.head === 'string' && HEAD.test(r.head) && (r.verdict === 'green' || r.verdict === 'red')
      && typeof r.at === 'string') {
      const atMs = Date.parse(r.at);
      if (!Number.isFinite(atMs) || atMs < sinceMs || atMs > now.getTime()) continue;
      const mainKey = typeof r.main === 'string' ? r.main : '';
      const key = `${r.pr}@${r.head}@${mainKey}`;
      const prev = latest.get(key);
      if (!prev || atMs >= prev.atMs) latest.set(key, { ...(r as unknown as HandVerdictRow), atMs });
    }
  }
  const d = desk();
  const activeKeys = new Set(d.store.list('cheap-check-')
    .filter(j => j.kind === 'cheap-check' && !TERMINAL.has(j.status) && typeof j.params.main === 'string')
    .map(j => `${j.params.pr}@${j.params.head}@${j.params.main}`));
  let skippedNoMain = 0, skippedAlreadyMeasured = 0, skippedActive = 0;
  const eligible: (HandVerdictRow & { atMs: number })[] = [];
  for (const [key, r] of latest) {
    if (!r.main || !HEAD.test(r.main)) { skippedNoMain++; continue; }
    if (measured.has(key) || headVerdict(d.store, r.pr, r.head, r.main) !== 'none') { skippedAlreadyMeasured++; continue; }
    if (activeKeys.has(key)) { skippedActive++; continue; }
    eligible.push(r);
  }
  eligible.sort((a, b) => b.atMs - a.atMs || b.pr - a.pr);
  const selected = eligible.slice(0, count);
  const reds = eligible.filter(r => r.verdict === 'red');
  if (count > 0 && reds.length > 0 && !selected.some(r => r.verdict === 'red')) {
    selected[selected.length - 1] = reds[0]!;
    selected.sort((a, b) => b.atMs - a.atMs || b.pr - a.pr);
  }
  const outRows: HandVerdictRow[] = [];
  for (const c of selected) {
    outRows.push(registerHandVerdict({
      pr: c.pr, head: c.head, verdict: c.verdict, source: c.source || 'remeasure', main: c.main, now, samplePct: 100, verdictAt: c.at,
    }, desk));
  }
  return {
    picked: selected.length,
    submitted: outRows.filter(r => r.registered).length,
    green: selected.filter(r => r.verdict === 'green').length,
    red: selected.filter(r => r.verdict === 'red').length,
    skippedNoMain, skippedAlreadyMeasured, skippedActive,
    rows: outRows,
  };
}

/** Live: the repo's origin/main as this host last fetched it (no fetch — a stale main still pins a valid job). */
export function liveMain(repo: string): string | null {
  try { return execFileSync('git', ['-C', repo, 'rev-parse', 'refs/remotes/origin/main'], { encoding: 'utf8' }).trim(); }
  catch { return null; }
}

export const appendRow = (ledgerFile: string, row: HandVerdictRow): void => { appendFileSync(ledgerFile, `${JSON.stringify(row)}\n`); };
