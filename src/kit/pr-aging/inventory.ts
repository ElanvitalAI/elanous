// Kit pr-aging/inventory — PR-INVENTORY-KPI (CEO 12-19 15:3x · OP 조직 결정 PR-INVENTORY-RNR). The «PR 재고» stage of the KPI tree:
// A = TC · R = DSP (repair · adoption reassignment) ⊕ the PR triage organ · TRAIN-MANAGER keeps GREEN → land only.
//
// S: 12-19 — 500+ open PRs · 352 drafts · 396 older than 24h. C: every stage KPI counted only what entered its own line, so a PR that
//    fell out as RED / FAIL / draft was on no KPI at all. Q: who answers for the open set itself, and with which numbers? A: four
//    numbers over the open set the PR triage already reads (shared open-PR snapshot ⊕ head commit times ⊕ same-head PREGATE-RED
//    receipts ⊕ the review admission) — no new GitHub call:
//      open_pr_inventory        open PRs (drafts included)
//      pr_age_p90_h             p<age_percentile> of open PR age (createdAt) in hours
//      draft_stale_24h          drafts whose head is unchanged ≥ draft_stale_hours
//      red_fail_untouched_4h    open PRs whose current head carries a pregate RED or a review FAIL and that got no new commit for
//                               ≥ untouched_after_fail_hours since that verdict (same head = no new commit since)
//
// 세 얼굴: 관측 = <stateRoot>/land-graph/pr-triage.json `inventory` (the triage count/run writes it) → situation.json measures
//   openPrInventory · prAgeP90H · draftStale24h · redFailUntouched4h / 판단 근거 = graphs/policies/pr-aging.yaml `inventory:` ⊕ the
//   facts above / 수복과 인계 = a value that cannot be read is null (OP-KPI-TREE-HONEST «미측정» → the KPI tree's unmeasured Rx to TC),
//   never a made-up 0 · a breach is the weakest-stage owner card (kit/kpi-drop why loop → TC) like every other stage.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { prAgingPolicyPath, type HeadAt } from './index.js';
import type { PassedWaiting, PassedWaitingRow } from './passed-waiting.js';

export interface PrInventoryPolicy {
  readonly draftStaleHours: number;
  readonly untouchedAfterFailHours: number;
  readonly agePercentile: number;
  readonly passedWaitingHours: number;
  /** pr-triage.json older than this = the inventory is not measured (null) */
  readonly maxAgeMin: number;
}

/** Parse the `inventory:` section of graphs/policies/pr-aging.yaml · a missing / invalid value throws (never defaulted). */
export function parsePrInventoryPolicy(text: string): PrInventoryPolicy {
  const v = (parse(text) as Record<string, unknown> | null)?.inventory as Record<string, unknown> | undefined;
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('pr-inventory policy: invalid inventory');
  const num = (key: string, max = Number.POSITIVE_INFINITY): number => {
    const n = v[key];
    if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0 || n > max) throw new Error(`pr-inventory policy: invalid inventory.${key}`);
    return n;
  };
  return {
    draftStaleHours: num('draft_stale_hours'), untouchedAfterFailHours: num('untouched_after_fail_hours'),
    agePercentile: num('age_percentile', 100), maxAgeMin: num('max_age_min'), passedWaitingHours: num('passed_waiting_hours'), // not-policy: a percentile is at most 100
  };
}

/** The live inventory policy · null = unreadable / invalid. */
export function livePrInventoryPolicy(path = prAgingPolicyPath()): PrInventoryPolicy | null {
  try { return parsePrInventoryPolicy(readFileSync(path, 'utf8')); } catch { return null; }
}

/** One open PR as the inventory reads it (a TriagePr satisfies it). */
export interface InventoryPr {
  readonly pr: number; readonly draft: boolean; readonly headAt: HeadAt | null; readonly redSteps: readonly string[];
  /** PR creation (ms) · null / absent = unknown */
  readonly createdAt?: number | null;
  /** newest same-head PREGATE-RED receipt time (ms) · null / absent = unknown (the head time stands in: a lower bound) */
  readonly redAt?: number | null;
  /** a PREGATE-RED receipt taken on this very head · absent = redSteps decides (a source without the split) */
  readonly sameHeadRed?: boolean;
  /** the current head's review admission is a FAIL (review-hold cls review-fail) · null = the gate was unreadable (unknown) ·
   *  absent = the source has no review reader (not failing) */
  readonly reviewFail?: boolean | null;
}

export interface PrInventory {
  readonly at: string;
  readonly open_pr_inventory: number;
  readonly pr_age_p90_h: number | null;
  readonly draft_stale_24h: number | null;
  readonly red_fail_untouched_4h: number | null;
  /** PASSED-PR-WAITING (kit/pr-aging/passed-waiting) · null = not measured */
  readonly passed_waiting_1h: number | null;
  readonly passedWaiting: readonly PassedWaitingRow[];
  /** PRs whose fact was unknown — any unknown makes that number null (a partial count is never shown as the whole set's) */
  readonly unknown: { readonly created: number; readonly draftHead: number; readonly failAt: number };
  /** the PR numbers behind the two «act on these» counts among the known PRs (DSP / triage read them) */
  readonly staleDrafts: readonly number[];
  readonly untouchedAfterFail: readonly number[];
}

const HOUR_MS = 3_600_000; // not-policy: unit conversion
const oneDecimal = (x: number): number => Math.round(x * 10) / 10; // not-policy: display rounding

/** Nearest-rank percentile (p in 0..100] of a non-empty list. */
function percentile(xs: readonly number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]!; // not-policy: percent
}

type FailRead = { pr: number; state: 'hit' | 'miss' | 'unknown' };
/** One PR against red_fail_untouched_4h: the last verdict on THIS head (same-head RED receipt time · a review FAIL at its lower bound,
 *  the head time) older than the window = hit · no verdict = miss · a verdict whose time — or a review state — is unknown = unknown. */
function failRead(p: InventoryPr, pol: PrInventoryPolicy, nowMs: number): FailRead {
  const head = p.headAt?.at ?? null;
  const red = p.sameHeadRed ?? p.redSteps.length > 0;
  const times: Array<number | null> = [];
  if (red) times.push(typeof p.redAt === 'number' ? p.redAt : head);
  if (p.reviewFail === true) times.push(head); // the review verdict time is not on file — the head time is its lower bound
  if (!times.length) return { pr: p.pr, state: p.reviewFail === null ? 'unknown' : 'miss' };
  if (times.some(t => t === null || !Number.isFinite(t))) return { pr: p.pr, state: 'unknown' };
  const at = Math.max(...(times as number[]));
  return { pr: p.pr, state: nowMs - at >= pol.untouchedAfterFailHours * HOUR_MS ? 'hit' : 'miss' };
}

/** The four inventory numbers over the open set. A number with any unknown fact among its PRs (or an incomplete snapshot) is null
 *  (unmeasured), never a partial count passed off as the whole set's · an empty open set is a real 0. */
export function prInventory(prs: readonly InventoryPr[], pol: PrInventoryPolicy, nowMs: number, passed?: PassedWaiting, complete = true): PrInventory {
  const open = [...new Map(prs.map(p => [p.pr, p] as const)).values()];
  const ages = open.flatMap(p => (typeof p.createdAt === 'number' && Number.isFinite(p.createdAt) ? [Math.max(0, nowMs - p.createdAt) / HOUR_MS] : []));
  const drafts = open.filter(p => p.draft);
  const draftKnown = drafts.filter(p => p.headAt !== null);
  const staleDrafts = draftKnown.filter(p => nowMs - p.headAt!.at >= pol.draftStaleHours * HOUR_MS).map(p => p.pr).sort((a, b) => a - b);
  const fails = open.map(p => failRead(p, pol, nowMs));
  const untouched = fails.filter(f => f.state === 'hit').map(f => f.pr).sort((a, b) => a - b);
  const unknown = { created: open.length - ages.length, draftHead: drafts.length - draftKnown.length, failAt: fails.filter(f => f.state === 'unknown').length };
  return {
    at: new Date(nowMs).toISOString(),
    open_pr_inventory: open.length,
    pr_age_p90_h: !complete || unknown.created ? null : ages.length ? oneDecimal(percentile(ages, pol.agePercentile)) : 0,
    draft_stale_24h: !complete || unknown.draftHead ? null : staleDrafts.length,
    red_fail_untouched_4h: !complete || unknown.failAt ? null : untouched.length,
    passed_waiting_1h: !complete || !passed || passed.unknown ? null : passed.rows.length,
    unknown, staleDrafts, untouchedAfterFail: untouched, passedWaiting: passed?.rows ?? [],
  };
}

/** The situation measures (src/kit/liaison Situation keys) from pr-triage.json's `inventory` — absent / stale / future / malformed = null each. */
export interface PrInventoryMeasures {
  readonly openPrInventory: number | null; readonly prAgeP90H: number | null; readonly draftStale24h: number | null; readonly redFailUntouched4h: number | null; readonly passedWaiting1h: number | null;
}
export const NO_INVENTORY: PrInventoryMeasures = { openPrInventory: null, prAgeP90H: null, draftStale24h: null, redFailUntouched4h: null, passedWaiting1h: null };

export function inventoryMeasures(raw: unknown, pol: PrInventoryPolicy | null, nowMs: number): PrInventoryMeasures {
  if (!pol || !raw || typeof raw !== 'object') return NO_INVENTORY;
  const inv = raw as Record<string, unknown>;
  const at = typeof inv.at === 'string' ? Date.parse(inv.at) : Number.NaN;
  // older than max_age_min = stale · as far in the future = a wrong clock (writer or reader) — both unmeasured
  if (!Number.isFinite(at) || Math.abs(nowMs - at) > pol.maxAgeMin * 60_000) return NO_INVENTORY; // not-policy: unit conversion
  const n = (k: string): number | null => (typeof inv[k] === 'number' && Number.isFinite(inv[k]) ? inv[k] as number : null);
  return { openPrInventory: n('open_pr_inventory'), prAgeP90H: n('pr_age_p90_h'), draftStale24h: n('draft_stale_24h'), redFailUntouched4h: n('red_fail_untouched_4h'), passedWaiting1h: n('passed_waiting_1h') };
}

/** Live read: <stateRoot>/land-graph/pr-triage.json → measures (unreadable = all null). */
export function readInventoryMeasures(triageFile: string, nowMs: number, pol: PrInventoryPolicy | null = livePrInventoryPolicy()): PrInventoryMeasures {
  try { return inventoryMeasures((JSON.parse(readFileSync(triageFile, 'utf8')) as { inventory?: unknown }).inventory, pol, nowMs); } catch { return NO_INVENTORY; }
}

/** The «PR 재고» KPI line (`eln fed kpi`): each measure with its KPI tree want · «미측정» for null — `wants` = measure → «≤ N». */
export function prInventoryLine(m: PrInventoryMeasures, wants: Readonly<Record<string, string>> = {}): string {
  const cell = (label: string, key: keyof PrInventoryMeasures, unit = ''): string =>
    `${label} ${m[key] === null ? '미측정' : `${m[key]}${unit}`}${wants[key] ? `/${wants[key]}` : ''}`;
  if (Object.values(m).every(v => v === null)) return 'PR 재고 (PR-LEAD): UNMEASURED (no fresh land-graph/pr-triage.json inventory)';
  return `PR 재고 (PR-LEAD): ${[cell('열린', 'openPrInventory'), cell('나이 p90', 'prAgeP90H', 'h'), cell('24h 묵은 draft', 'draftStale24h'), cell('RED/FAIL 4h 방치', 'redFailUntouched4h'), cell('통과 뒤 1h 대기', 'passedWaiting1h')].join(' · ')}`;
}
