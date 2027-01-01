// kit/landing-audit — the OP organ's landing auditor member (OP-ELAN-LANDING-AUDITOR · 내부 문서 `ELAN-COORDINATOR` §4c · §8b S2).
//
// S: the train ledger (train.jsonl) and the land graph ledger (ledger.jsonl) name every refusal; the train's own supervisor
//    (src/land-graph/train/refusals.ts) opens a pattern per code inside the train.
// C: 12-06~12-09 Claude OP counted the top-5 refusals by hand every :23, sent the first one to its owner and re-measured the next
//    hour. A prescription ignored twice never moved to anyone else, a card with no recipient stayed buried (#43719 · 2 days), and
//    a dead receiver was prescribed to all the same.
// Q: how does the OP organ triage the last hour of refusals, heal each class itself, verify the effect and hand it on — alone?
// A: one pure audit over normalized refusal rows: classes (graphs/policies/op-landing-audit.yaml · first match · no regex) → top N
//    → per class its acts on the oldest PRs not acted on at that head yet → the first class is compared with the previous audit
//    (cleared_ratio) → not shrunk = the next owner of the succession (owner → up → up of up → escalate_to) · a receiver that is
//    down (tick file stale) or does not consume prescriptions gets no act — its share goes to the next owner / the stand-in.
//
// Three faces: observe = one audit row (<state>/elan/organs/op/landing-audit.jsonl) with top · first · verify · acts (rc) /
//   judgement basis = the window rows ⊕ the policy ⊕ receiver liveness / repair & hand-off = acts on owner rows ⊕ succession.
import { parseTold, type Told, type ToldPolicy } from './told.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { isLedgerRefusal } from '../../land-graph/refusal-events.js';
import { ENDED_ELSEWHERE } from '../../land-graph/train/ended-prs.js';
import { NO_ANSWER, NOT_MINE, parseDoorStop, undelivered, type Door, type DoorStop } from './doors.js';
import { parseWaits, waitOf, type WaitDoor, type WaitPolicy } from './waits.js';

export const POLICY_PATH = join(import.meta.dir, '../../../graphs/policies/op-landing-audit.yaml');
const MIN_MS = 60_000; // not-policy: unit conversion

export interface ClassRule {
  readonly id: string;
  readonly match: { readonly cls?: readonly string[]; readonly text?: readonly string[]; readonly shard_red?: boolean; readonly ownerless_card?: boolean };
  readonly owner: string;
  readonly acts: readonly string[];
  /** REPAIR-LANE-STOP-AFTER-N: an «정리 대기» class (e.g. needs-rebuild — the author rebuilds or closes) is counted on the row's
   *  `aside` list, never in the top N: a backlog of given-up heads must not rank first and hide the class that can still be healed. */
  readonly aside?: boolean;
  /** PRs acted on in one audit (default acts_per_class_max) */
  readonly acts_max?: number;
  /** CHECK-RED-REACHES-REPAIR: the act is a door that does the work, not a request to the owner. It runs even when the succession has
   *  reached escalate_to, where a request would have no reader. */
  readonly door_act?: boolean;
}
export interface Receiver { readonly agent: string; readonly tick_file: string; readonly fresh_min: number; readonly consumes_prescriptions?: boolean }
export interface AuditPolicy {
  readonly window_min: number; readonly top_n: number; readonly cleared_ratio: number; readonly acts_per_class_max: number;
  readonly act_timeout_ms: number; readonly acts_budget_ms: number; readonly door_fail_escalate_after?: number; readonly tail_bytes: number; readonly from: string; readonly escalate_to: string; readonly stand_in: string;
  readonly receivers: Readonly<Record<string, Receiver>>;
  readonly classes: readonly ClassRule[];
  readonly acts: Readonly<Record<string, readonly string[]>>;
  /** LANDING-AUDIT-CANDIDATES-ONLY: rows that are not landing candidates (absent block = nothing dropped). */
  readonly not_candidates?: NotCandidates;
  readonly skipped?: readonly { id: ExcludedWhy; text: readonly string[]; cls?: readonly string[] }[];
  readonly hold_age_min?: number;
  readonly hold_list_max?: number;
  readonly main_ref?: string;
  /** LANDING-WAITS-NOT-REFUSALS: rows that are a line at a door (absent = none). */
  readonly waits?: WaitPolicy;
  readonly door_stop: DoorStop;
  /** PR-FIX-MAIL-REACHES-REPAIR: absent = not counted */
  readonly told?: ToldPolicy;
}
export interface NotCandidates {
  readonly row_text: readonly string[]; readonly draft_why: readonly string[];
  readonly merged_events: readonly string[]; readonly merged_why: readonly string[];
}

export function loadAuditPolicy(path = POLICY_PATH): AuditPolicy {
  const d = parseYaml(readFileSync(path, 'utf8')) as Record<string, unknown>;
  const num = (k: string): number => {
    const v = d[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`op-landing-audit: ${k} must be a non-negative number`);
    return v;
  };
  const str = (k: string): string => { const v = d[k]; if (typeof v !== 'string' || !v) throw new Error(`op-landing-audit: ${k} required`); return v; };
  const classes = Array.isArray(d.classes) ? d.classes as ClassRule[] : [];
  const acts = (d.acts ?? {}) as Record<string, string[]>;
  for (const c of classes) for (const a of c.acts) if (!acts[a]) throw new Error(`op-landing-audit: class ${c.id} names unknown act ${a}`);
  const waits = d.waits ? parseWaits(d.waits) : null;
  if (waits?.rules.some(r => r.target_min) && !acts['wait-notice']) throw new Error('op-landing-audit: acts.wait-notice required');
  if (!acts.succession) throw new Error('op-landing-audit: acts.succession required');
  return {
    window_min: num('window_min'), top_n: num('top_n'), cleared_ratio: num('cleared_ratio'), acts_per_class_max: num('acts_per_class_max'),
    act_timeout_ms: num('act_timeout_ms'), acts_budget_ms: num('acts_budget_ms'),
    ...(d.door_fail_escalate_after !== undefined ? { door_fail_escalate_after: num('door_fail_escalate_after') } : {}),
    tail_bytes: num('tail_bytes'), from: str('from'), escalate_to: str('escalate_to'), stand_in: str('stand_in'),
    receivers: (d.receivers ?? {}) as Record<string, Receiver>, classes, acts, door_stop: parseDoorStop(d.door_stop),
    skipped: (d.skipped ?? []) as AuditPolicy['skipped'],
    hold_age_min: Math.max(1, Math.min(10080, num('hold_age_min'))), // clamp: one minute to one week
    hold_list_max: Math.max(1, Math.min(20, num('hold_list_max'))), // clamp: a message stays one short line
    main_ref: str('main_ref'),
    ...(d.not_candidates ? { not_candidates: notCandidatesOf(d.not_candidates) } : {}), ...(waits ? { waits } : {}), ...(d.told ? { told: parseTold(d.told) } : {}),
  };
}

function notCandidatesOf(raw: unknown): NotCandidates {
  const o = (raw ?? {}) as Record<string, unknown>;
  const list = (k: string): string[] => {
    const v = o[k];
    if (!Array.isArray(v) || !v.every(x => typeof x === 'string' && x)) throw new Error(`op-landing-audit: not_candidates.${k} must be a list of phrases`);
    return v as string[];
  };
  return { row_text: list('row_text'), draft_why: list('draft_why'), merged_events: list('merged_events'), merged_why: list('merged_why') };
}

export type ExcludedWhy = 'draft' | 'merged' | 'claimed' | 'hold' | 'wait';
/** LANDING-AUDIT-CANDIDATES-ONLY: refusal rows minus the ones that are not landing candidates — a draft PR (its newest draft row is
 *  newer than any other row of it in the tails), a merged PR (a landed row or a «state MERGED» unpark-drop anywhere in the tails), a
 *  row whose text is the single-PR land graph's own claim. `excluded` counts the dropped rows by why (the audit row carries it). */
export function candidateRows(rows: readonly RefusalRow[], train: readonly Raw[], ledger: readonly Raw[], p: Pick<AuditPolicy, 'not_candidates' | 'skipped' | 'waits'>):
  { rows: RefusalRow[]; excluded: Partial<Record<ExcludedWhy, number>> } {
  const nc = p.not_candidates ?? { row_text: [], draft_why: [], merged_events: [], merged_why: [] };
  const why = (v: unknown) => String(v ?? '');
  const isDraftWhy = (text: string) => nc.draft_why.some(w => text === w || text.startsWith(`${w} `) || text.startsWith(`${w}:`) || text.startsWith(`${w} ·`));
  const merged = new Set<number>();
  const draftAt = new Map<number, number>(); const otherAt = new Map<number, number>();
  for (const r of [...train, ...ledger]) {
    if (typeof r.pr !== 'number') continue;
    if (nc.merged_events.includes(String(r.event)) || (r.event === 'train.unpark-drop' && nc.merged_why.some(w => why(r.why).includes(w)))) merged.add(r.pr);
    const t = Date.parse(why(r.at));
    if (!Number.isFinite(t)) continue;
    const m = isDraftWhy(why(r.why)) ? draftAt : otherAt;
    if (t > (m.get(r.pr) ?? -Infinity)) m.set(r.pr, t);
  }
  const excluded: Partial<Record<ExcludedWhy, number>> = {};
  const out = rows.filter(r => {
    const skipped = p.skipped?.find(c => c.cls?.includes(r.cls ?? '') || c.text.some(t => r.text.startsWith(t)));
    const reason: ExcludedWhy | null = ( nc.row_text.some(t => r.text.includes(t)) ? 'claimed'
      : r.pr !== null && merged.has(r.pr) ? 'merged'
      : r.pr !== null && (isDraftWhy(r.text) || (draftAt.get(r.pr) ?? -Infinity) > (otherAt.get(r.pr) ?? -Infinity)) ? 'draft'
      : skipped?.id ?? (waitOf(r.cls, r.text, p.waits) ? 'wait' : null));
    if (reason) excluded[reason] = (excluded[reason] ?? 0) + 1;
    return !reason;
  });
  return { rows: out, excluded };
}

/** One refusal, whichever ledger said it. */
export interface RefusalRow {
  readonly at: number; readonly pr: number | null; readonly head: string | null; readonly source: 'train' | 'ledger';
  readonly cls: string | null; readonly text: string; readonly host: string | null; readonly shardRed: boolean; readonly ownerlessCard: boolean;
  /** a train shard red: the build commit and the cars riding it (train.build / train.check `cars`) — the culprit when known. */
  readonly train?: TrainAttribution;
}
/** Who rode a red build: `culprit` = a car (one-car train · the train's own classify culprit · the shard detail names it) or
 *  «unattributed» said out loud (a multi-car train nobody singled out · a commit with no build/check row in the tail). */
export interface TrainAttribution {
  readonly commit: string; readonly cars: readonly number[]; readonly culprit: number | 'unattributed';
  readonly by: 'single-car' | 'classify' | 'detail' | 'no-build-row' | null;
}
type Raw = Record<string, unknown>;
const s = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/** train.jsonl ⊕ ledger.jsonl → refusal rows inside [fromMs, toMs). Train: parked · hold · a red shard on a host. Ledger: a refuse or
 *  skip decision · a card with no recipient. Everything else (lands · intakes · green shards) is not a refusal. */
export function refusalRows(train: readonly Raw[], ledger: readonly Raw[], fromMs: number, toMs: number): RefusalRow[] {
  const out: RefusalRow[] = [];
  const inWin = (r: Raw): number | null => { const t = Date.parse(String(r.at ?? '')); return Number.isFinite(t) && t >= fromMs && t < toMs ? t : null; };
  const prOf = (r: Raw): number | null => (typeof r.pr === 'number' ? r.pr : null);
  const attribute = trainAttribution(train);
  // a shard red is «host-only» only when the same build commit was green for the same shard on another host in the window —
  // red on every host it ran on is the build's own red (the train's business), counted as `shard-red`, never quarantined.
  const greens = new Map<string, Set<string>>();
  for (const r of train) {
    if (r.event === 'train.shard' && r.verdict === 'green' && s(r.host) && inWin(r) !== null) {
      const k = `${String(r.commit)}|${String(r.shard)}`; const g = greens.get(k) ?? new Set<string>(); g.add(String(r.host)); greens.set(k, g);
    }
  }
  for (const r of train) {
    const at = inWin(r); if (at === null) continue;
    if (r.event === 'train.parked' || r.event === 'train.hold') {
      out.push({ at, pr: prOf(r), head: s(r.head), source: 'train', cls: null, text: String(r.why ?? ''), host: null, shardRed: false, ownerlessCard: false });
    } else if (r.event === 'train.hand-verdict' && r.verdict === 'red') {
      out.push({ at, pr: prOf(r), head: s(r.head), source: 'train', cls: s(r.cls), text: String(r.why ?? 'red'), host: null, shardRed: false, ownerlessCard: false });
    } else if (r.event === 'train.shard' && r.verdict === 'red' && s(r.host)) {
      const others = [...(greens.get(`${String(r.commit)}|${String(r.shard)}`) ?? [])].filter(h => h !== r.host);
      const hostOnly = others.length > 0;
      out.push({ at, pr: prOf(r), head: s(r.commit), source: 'train', cls: hostOnly ? null : 'shard-red',
        text: `${String(r.shard ?? '')} red on ${String(r.host)}${hostOnly ? ` · green on ${others.join(',')}` : ' · red wherever it ran'}`,
        host: hostOnly ? s(r.host) : null, shardRed: hostOnly, ownerlessCard: false, train: attribute(String(r.commit ?? ''), String(r.detail ?? ''), at) });
    }
  }
  for (const r of ledger) {
    const at = inWin(r); if (at === null || r.synthetic) continue;
    if (isLedgerRefusal(r) || (r.event === 'decision' && r.action === 'hold')) {
      out.push({ at, pr: prOf(r), head: s(r.head), source: 'ledger', cls: s(r.cls), text: String(r.why ?? ''), host: null, shardRed: false, ownerlessCard: false });
    } else if (r.event === 'card' && (!Array.isArray(r.to) || r.to.length === 0) && !String(r.why ?? '').startsWith('incident mail')) {
      // `to: []` with «incident mail (case …)» is not ownerless: the case ledger names the owner and its clock (INCIDENT-ONE-OWNER-CLOCK ·
      // 12-09 HQ: 2,955 of 2,968 empty-`to` cards) — only a card that reached nobody at all is ownerless.
      out.push({ at, pr: prOf(r), head: s(r.head), source: 'ledger', cls: s(r.cls), text: String(r.why ?? ''), host: null, shardRed: false, ownerlessCard: true });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

const carsOf = (r: Raw): number[] => (Array.isArray(r.cars) ? r.cars.filter((c): c is number => typeof c === 'number') : []);
const HEAD_IN_DETAIL = /\bhead=([0-9a-f]{7,40})/u;
/** A build commit → its cars (every train.build row ⊕ any other train row carrying `commit` + `cars` ⊕ the `head=` of a train.check detail — the whole tail, not the window: the
 *  build row precedes its shards) → the culprit: one car · a later `train.classify` culprit among the cars · a car the detail names. */
export function trainAttribution(train: readonly Raw[]): (commit: string, detail: string, atMs: number) => TrainAttribution {
  const byCommit = new Map<string, { cars: number[]; at: number }>();
  const put = (commit: string, cars: number[], at: number) => { if (commit && cars.length && !byCommit.has(commit)) byCommit.set(commit, { cars, at }); };
  for (const r of train) {
    const at = Date.parse(String(r.at ?? ''));
    if (r.event === 'train.build') put(String(r.commit ?? ''), carsOf(r), at);
  }
  // a speculative / prefix / carried build names its cars on its own row (train.speculate · train.prefix · train.shard-confirm …)
  for (const r of train) if (r.event !== 'train.build' && typeof r.commit === 'string') put(r.commit, carsOf(r), Date.parse(String(r.at ?? '')));
  for (const r of train) {
    if (r.event !== 'train.check') continue;
    const head = HEAD_IN_DETAIL.exec(String(r.detail ?? ''))?.[1];
    if (head && ![...byCommit.keys()].some(k => k.startsWith(head))) put(head, carsOf(r), Date.parse(String(r.at ?? '')));
  }
  const culprits = train.filter(r => r.event === 'train.classify' && r.choice === 'culprit' && typeof r.pr === 'number')
    .map(r => ({ pr: r.pr as number, at: Date.parse(String(r.at ?? '')) }));
  return (commit, detail, atMs) => {
    const hit = byCommit.get(commit) ?? [...byCommit.entries()].find(([k]) => commit.length >= 7 && (k.startsWith(commit) || commit.startsWith(k)))?.[1];
    const c12 = commit.slice(0, 12);
    if (!hit) return { commit: c12, cars: [], culprit: 'unattributed', by: 'no-build-row' };
    const cars = hit.cars;
    if (cars.length === 1) return { commit: c12, cars, culprit: cars[0]!, by: 'single-car' };
    const ruled = culprits.find(x => cars.includes(x.pr) && x.at >= hit.at && x.at >= atMs - 3_600_000); // not-policy: one train life
    if (ruled) return { commit: c12, cars, culprit: ruled.pr, by: 'classify' };
    const named = cars.filter(car => new RegExp(`(^|[^0-9])${car}([^0-9]|$)`, 'u').test(detail));
    if (named.length === 1) return { commit: c12, cars, culprit: named[0]!, by: 'detail' };
    return { commit: c12, cars, culprit: 'unattributed', by: null };
  };
}

/** PRs some ledger row acted on after `sinceMs` (not a refusal: parked · hold · refuse/skip · not the train's note that it ended elsewhere) — a prescription's owner consumed it. */
export function actedPrsSince(train: readonly Raw[], ledger: readonly Raw[], sinceMs: number): Set<number> {
  const out = new Set<number>();
  for (const r of [...train, ...ledger]) {
    const t = Date.parse(String(r.at ?? ''));
    if (!(t > sinceMs) || typeof r.pr !== 'number' || r.synthetic) continue;
    if (r.event === 'train.parked' || r.event === 'train.hold' || (r.event === 'decision' && (r.action === 'refuse' || r.action === 'skip' || r.action === 'hold')) || (r.event === 'train.unpark-drop' && r.why === ENDED_ELSEWHERE)) continue;
    out.add(r.pr);
  }
  return out;
}

/** First matching class id · unmatched = `other:<cls | first words>` (counted, never acted on). */
export function classOf(row: RefusalRow, p: AuditPolicy): string {
  for (const c of p.classes) {
    const m = c.match;
    if (m.ownerless_card) { if (row.ownerlessCard) return c.id; continue; }
    if (row.ownerlessCard) continue;
    if (m.shard_red) { if (row.shardRed) return c.id; continue; }
    if (row.cls && m.cls?.includes(row.cls)) return c.id;
    if (m.text?.some(t => row.text.includes(t))) return c.id;
  }
  return `other:${row.cls ?? (row.text.split(/[:·(]/u)[0]?.trim().slice(0, 40) || 'unknown')}`;
}

export interface TopClass {
  /** count = distinct PR@head units (a row without a PR counts as itself) · rows = raw refusal rows behind them */
  readonly id: string; readonly count: number; readonly rows?: number; readonly prs: readonly number[];
  /** red builds of this class: cars ⊕ culprit (or «unattributed») · `reds` = red shard rows of that commit in the window */
  readonly trains?: readonly (TrainAttribution & { readonly reds: number })[];
}
export type ReceiverState = 'up' | 'down' | 'no-consume' | 'unobserved' | 'not-landed';
/** A receiver observed through its own ledger (not a tick file): COS intake · OP ceo ticks. */
export interface ObservedReceiver {
  readonly state: 'up' | 'down' | 'not-landed'; readonly ledger: string; readonly ageMin: number | null;
  /** COS: a routed row (an owner named) inside this window */
  readonly prescription?: boolean;
}
export interface ActRow {
  readonly class: string; readonly act: string; readonly pr: number | null; readonly head: string | null; readonly host: string | null;
  readonly owner: string; readonly argv: readonly string[]; rc?: number | null; out?: string; ms?: number; result?: 'done' | '처방 못 함';
}

/** An act is `done` only when rc === 0; null or non-zero is `처방 못 함`. */
export const actResultOf = (rc: number | null | undefined): 'done' | '처방 못 함' => (rc === 0 ? 'done' : '처방 못 함');

/** Doors that hit >= threshold consecutive failures during currentActs (carrying over trailing streaks from prev; rc === 0 resets). */
export function consecutiveDoorFailures(prev: readonly AuditRow[], currentActs: readonly ActRow[], threshold: number): Array<{ act: string; count: number; lastOut?: string }> {
  if (!(threshold > 0)) return [];
  const streak = new Map<string, number>();
  for (const p of prev) {
    for (const a of p.acts) streak.set(a.act, a.rc === 0 ? 0 : (streak.get(a.act) ?? 0) + 1);
  }
  const hit = new Map<string, { count: number; lastOut?: string }>();
  for (const a of currentActs) {
    if (a.rc === 0) { streak.set(a.act, 0); continue; }
    const count = (streak.get(a.act) ?? 0) + 1;
    streak.set(a.act, count);
    if (count >= threshold) {
      const prevHit = hit.get(a.act);
      if (!prevHit || count >= prevHit.count) hit.set(a.act, { count, ...(a.out || prevHit?.lastOut ? { lastOut: a.out || prevHit?.lastOut } : {}) });
    }
  }
  return [...hit.entries()].map(([act, v]) => ({ act, ...v }));
}
/** What the repair lane did with one PR@head an earlier audit asked for · no-answer = no row on that head in time. */
export interface RepairResult { readonly pr: number; readonly head: string; readonly asked_at: string; readonly result: string; readonly why: string }
export interface SuccessionRow { readonly class: string; readonly from: string; readonly to: string; readonly why: string; readonly argv: readonly string[]; rc?: number | null }
export interface AuditRow {
  readonly skipped?: { readonly count: number; readonly byClass: Partial<Record<ExcludedWhy, number>> };
  readonly landsPerHour?: { readonly total: number; readonly train: number; readonly hand: number; readonly unknown: number } | null;
  readonly pipeline?: Pick<import('../stage-capacity/index.js').StageTable, 'at' | 'stages'> | null;
  readonly at: string; readonly window_min: number; readonly total: number;
  /** LANDING-AUDIT-CANDIDATES-ONLY: rows dropped before counting (not landing candidates) */
  readonly excluded?: Partial<Record<ExcludedWhy, number>>;
  /** LANDING-WAITS-NOT-REFUSALS: the lines standing at each door now (count · oldest · the door's owner), never ranked as refusals */
  readonly waits?: readonly WaitDoor[];
  readonly top: readonly TopClass[];
  /** «정리 대기»: aside classes (ClassRule.aside) — counted here, out of the top N · no act · no succession. */
  readonly aside?: readonly TopClass[];
  readonly first: { readonly class: string; readonly count: number; readonly owner: string | null; readonly step: number } | null;
  /** prev = the previous row's #1 · now = this row's #1 · reduced = now.count < prev.count (null without a previous row) ·
   *  prevClass/nowCount/cleared = the previous #1 class counted again now (the succession step). */
  readonly verify: {
    readonly prev: { readonly class: string; readonly count: number } | null; readonly now: { readonly class: string; readonly count: number } | null;
    readonly reduced: boolean | null;
    readonly prevClass: string | null; readonly prevCount: number | null; readonly nowCount: number | null; readonly cleared: boolean | null;
  } | null;
  readonly receivers: Readonly<Record<string, ReceiverState>>;
  readonly observed?: Readonly<Record<string, ObservedReceiver>>;
  /** the previous prescription's owner: consumed (a row on a prescribed PR since) or not → handed to the stand-in */
  readonly consumed?: { readonly owner: string; readonly class: string; readonly consumed: boolean; readonly why: string } | null;
  /** notices recorded on the organ ledger (the organ captain reads its own row — no self-mail) */
  readonly notices?: readonly { readonly to: string; readonly why: string }[];
  readonly results?: readonly RepairResult[];
  /** the doors that failed the last audits, by act and cause (doors.ts) */
  readonly doors?: readonly Door[];
  /** the PRs the repair owner was told about and what became of them (told.ts) · null = not measured */
  readonly told?: Told | null;
  readonly acts: readonly ActRow[];
  readonly succession: readonly SuccessionRow[];
  readonly escalate: { readonly to: string; readonly why: string } | null;
  /** operating values that end within the hour or ended in the last one (OPS-EXPIRY-ASKS) · absent = none */
  readonly ops_expiry?: readonly import('../ops-values/expiry-notice.js').ExpiryLine[] | { readonly error: string };
}

export interface AuditInput {
  readonly rows: readonly RefusalRow[];
  readonly excluded?: Partial<Record<ExcludedWhy, number>>;
  readonly waits?: readonly WaitDoor[];
  readonly prev: readonly AuditRow[];
  /** what this audit read about earlier repair requests (earlier audits' answers are on their rows) */
  readonly results?: readonly RepairResult[];
  readonly nowMs: number;
  readonly policy: AuditPolicy;
  /** liaison-map `up` of an address (null at the top). */
  readonly upOf: (address: string) => string | null;
  /** receiver address → its tick file age in minutes (null = no tick file). */
  readonly tickAgeMin: (address: string) => number | null;
  /** receivers seen through their own ledgers (COS · OP) — beats «unobserved» */
  readonly observed?: Readonly<Record<string, ObservedReceiver>>;
  /** PRs a ledger row acted on since the previous audit (actedPrsSince) — absent = the consumption check is skipped */
  readonly actedPrs?: ReadonlySet<number>;
}

const fill = (argv: readonly string[], v: Readonly<Record<string, string>>): string[] =>
  argv.map(a => a.replace(/\{([a-z0-9]+)\}/gu, (m, k: string) => (k in v ? v[k]! : m)));

/** The audit: pure — the caller runs `acts[].argv` / `succession[].argv` and records the rc on the same row. */
export function auditLanding(i: AuditInput): AuditRow {
  const { policy: p, nowMs } = i;
  // REVIEW-HOLD-PARK-DEDUPE (12-10): one PR held on one head is ONE refusal, however often the train re-reads it — #44321 ·
  // #44630 parked every hold backoff on the same review-fail head counted 4 «review-hold» for 2 PRs and ranked the class #1.
  // A row with a PR counts once per class per PR@head · a row without a PR (a host-only shard red) counts as itself.
  const counts = new Map<string, { count: number; units: Set<string>; prs: Set<number>; rows: RefusalRow[] }>();
  i.rows.forEach((r, n) => {
    const id = classOf(r, p);
    const c = counts.get(id) ?? { count: 0, units: new Set<string>(), prs: new Set<number>(), rows: [] };
    const unit = r.pr !== null ? `${r.pr}@${(r.head ?? '').slice(0, 12)}` : `row:${n}`;
    if (!c.units.has(unit)) { c.units.add(unit); c.count++; }
    if (r.pr !== null) c.prs.add(r.pr); for (const car of r.train?.cars ?? []) c.prs.add(car); c.rows.push(r);
    counts.set(id, c);
  });
  const isAside = (id: string): boolean => !!p.classes.find(c => c.id === id)?.aside;
  const aside = [...counts.entries()].filter(([id]) => isAside(id)).sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .map(([id, c]): TopClass => ({ id, count: c.count, rows: c.rows.length, prs: [...c.prs].sort((a, b) => a - b) }));
  const top = [...counts.entries()].filter(([id]) => !isAside(id)).sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0])).slice(0, p.top_n)
    .map(([id, c]): TopClass => {
      const trains = new Map<string, TrainAttribution & { reds: number }>();
      for (const r of c.rows) if (r.train) { const t = trains.get(r.train.commit); if (t) t.reds++; else trains.set(r.train.commit, { ...r.train, reds: 1 }); }
      return { id, count: c.count, rows: c.rows.length, prs: [...c.prs].sort((a, b) => a - b), ...(trains.size ? { trains: [...trains.values()] } : {}) };
    });

  const receivers: Record<string, ReceiverState> = {};
  const state = (addr: string): ReceiverState => {
    if (receivers[addr]) return receivers[addr]!;
    const rc = p.receivers[addr];
    const seen = i.observed?.[addr];
    if (!rc && seen) { receivers[addr] = seen.state; return seen.state; }
    const age = i.tickAgeMin(addr);
    receivers[addr] = !rc ? 'unobserved' : age === null || age > rc.fresh_min ? 'down' : rc.consumes_prescriptions === false ? 'no-consume' : 'up';
    return receivers[addr]!;
  };
  for (const addr of new Set([...Object.keys(p.receivers), ...Object.keys(i.observed ?? {})])) state(addr);

  // Verify the previous audit's first class · did its owner consume the prescription? (a row on a prescribed PR since)
  const last = i.prev.length ? i.prev[i.prev.length - 1]! : null;
  let consumed: AuditRow['consumed'] = null;
  const notices: { to: string; why: string }[] = [];
  const handoffs: SuccessionRow[] = [];
  if (last?.first && i.actedPrs && last.first.owner && last.first.owner !== p.escalate_to && p.receivers[last.first.owner] && state(last.first.owner) === 'up') {
    const o = last.first.owner;
    const mine = last.acts.filter(a => a.owner === o && a.pr !== null && a.act !== 'wait-notice' && a.rc !== NOT_MINE);
    const delivered = mine.filter(a => a.rc === 0);
    const took = delivered.filter(a => i.actedPrs!.has(a.pr!));
    const ok = mine.length === 0 || took.length > 0;
    const why = mine.length === 0 ? `${o} had no PR act at ${last.at} — live tick counts`
      : ok ? `${o} acted on #${took.map(a => a.pr).join(',#')} since ${last.at}`
      : `${o} did not consume the ${last.at} prescription (${delivered.length}/${mine.length} delivered · no row on #${mine.map(a => a.pr).join(',#')} since)`;
    consumed = { owner: o, class: last.first.class, consumed: ok, why };
    if (!ok) {
      receivers[o] = 'no-consume'; // its share this hour goes to the stand-in (chain)
      const to = o === p.stand_in ? p.escalate_to : p.stand_in;
      handoffs.push({ class: last.first.class, from: o, to, why, argv: [] });
      notices.push({ to: p.from, why: `${why} → ${to}` });
    }
  }

  // The succession chain of an owner: owner → up → up of up → escalate_to. A no-consume receiver is replaced by the stand-in.
  const chain = (owner: string): string[] => {
    const out: string[] = [];
    let a: string | null = owner;
    while (a && !out.includes(a) && a !== p.escalate_to) { out.push(a); a = i.upOf(a); }
    out.push(p.escalate_to);
    return out.map(x => (state(x) === 'no-consume' ? p.stand_in : x));
  };
  /** the first live owner at or after `step` in the chain (a down one is skipped with a succession row). */
  const succession: SuccessionRow[] = [];
  const liveOwner = (cls: string, owner: string, step: number): { owner: string; step: number } => {
    const c = chain(owner);
    let k = Math.min(step, c.length - 1);
    while (k < c.length - 1 && state(c[k]!) === 'down') {
      succession.push({ class: cls, from: c[k]!, to: c[k + 1]!, why: `${c[k]} is down (tick file stale)`, argv: [] });
      k++;
    }
    return { owner: c[k]!, step: k };
  };

  let firstStep = 0;
  const nowTop = top[0] ? { class: top[0].id, count: top[0].count } : null;
  let verify: AuditRow['verify'] = { prev: null, now: nowTop, reduced: null, prevClass: null, prevCount: null, nowCount: null, cleared: null };
  if (last?.first) {
    const nowCount = counts.get(last.first.class)?.count ?? 0;
    const cleared = nowCount <= last.first.count * p.cleared_ratio;
    verify = { prev: { class: last.first.class, count: last.first.count }, now: nowTop, reduced: (nowTop?.count ?? 0) < last.first.count,
      prevClass: last.first.class, prevCount: last.first.count, nowCount, cleared };
    if (!cleared && top[0]?.id === last.first.class) firstStep = last.first.step + 1;
  }
  succession.push(...handoffs);

  // an act already done (rc 0) or answered «not mine» is never repeated; a full inbox and a repair the lane never answered are not done: same class · act · PR · head (no same-head re-gate) — a host act once per host
  const actKey = (cls: string, act: string, pr: number | null, head: string | null, host: string | null): string =>
    (host && pr === null ? `${cls}|${act}|host|${host}` : `${cls}|${act}|${pr}|${head ?? ''}|${host ?? ''}`);
  const acted = new Set<string>();
  const unanswered = new Set([...i.prev.flatMap(a => a.results ?? []), ...i.results ?? []].filter(r => r.result === NO_ANSWER).map(r => `${r.pr}@${r.head}@${r.asked_at}`));
  // 3 of «repair one» = the PR is in repair already. 3 of «goal repair» = a goal is in line now, and the next audit asks again.
  for (const a of i.prev) for (const x of a.acts) if ((x.rc === NOT_MINE && x.act !== 'repair-goal') || (x.rc === 0 && !undelivered(x) && !(x.act === 'repair-one' && unanswered.has(`${x.pr}@${x.head}@${a.at}`)))) acted.add(actKey(x.class, x.act, x.pr, x.head, x.host));
  const acts: ActRow[] = [];
  let first: AuditRow['first'] = null;
  let escalate: AuditRow['escalate'] = null;
  for (const [n, t] of top.entries()) {
    const rule = p.classes.find(c => c.id === t.id);
    if (!rule) {
      // the first class has no rule = a missing organ: nobody owns it — the think layer decides (one escalation · no act)
      if (n === 0) { first = { class: t.id, count: t.count, owner: p.escalate_to, step: 0 }; escalate = { to: p.escalate_to, why: `first class ${t.id} has no rule (${t.count} in ${p.window_min}m) — missing organ` }; }
      continue;
    }
    const { owner, step } = liveOwner(t.id, rule.owner, n === 0 ? firstStep : 0);
    if (n === 0) {
      first = { class: t.id, count: t.count, owner, step };
      if (firstStep > 0 && owner !== rule.owner) {
        succession.push({ class: t.id, from: chain(rule.owner)[Math.max(0, step - 1)]!, to: owner,
          why: `${t.id} first again (${verify?.prevCount} → ${verify?.nowCount}) — not shrunk`, argv: [] });
      }
    }
    if (owner === p.escalate_to) {
      if (n === 0) escalate = { to: p.escalate_to, why: `${t.id} stayed first through the succession (${t.count} in ${p.window_min}m)` };
      if (!rule.door_act) continue; // the think layer decides — no mechanical act on its behalf
    }
    const rows = counts.get(t.id)!.rows;
    const seen = new Set<string>();
    let done = 0;
    for (const r of rows) {
      if (done >= (rule.acts_max ?? p.acts_per_class_max)) break;
      const key = r.shardRed ? `host|${r.host}` : `${r.pr}|${r.head ?? ''}|${r.host ?? ''}`; // one quarantine per host
      if (seen.has(key)) continue;
      seen.add(key);
      let any = false;
      for (const act of rule.acts) {
        if (acted.has(actKey(t.id, act, r.pr, r.head, r.host))) continue;
        if ((act.includes('host') && !r.host) || (act !== 'owner-request' && act !== 'quarantine-request' && r.pr === null)) continue;
        const actOwner = owner;
        const v = { pr: String(r.pr ?? ''), head: r.head ?? '', head12: (r.head ?? '').slice(0, 12), owner: actOwner, from: p.from, host: r.host ?? '',
          class: t.id, text: r.text.slice(0, 400) || t.id, body: `${t.count}× in ${p.window_min}m · ${t.prs.length} PR · ${r.text.slice(0, 160)}` };
        acts.push({ class: t.id, act, pr: r.pr, head: r.head, host: r.host, owner: actOwner, argv: fill(p.acts[act]!, v) });
        any = true;
      }
      if (any) done++;
    }
  }
  // LANDING-WAITS-NOT-REFUSALS: a line older than its door's target goes to that door's owner. The same oldest PR@head still there at
  // the next audit goes one step up its chain (each step once), so an unanswered line neither repeats one mail nor stays silent.
  for (const w of i.waits ?? []) {
    if (!w.over) continue;
    const told = i.prev.flatMap(a => a.acts).filter(a => a.act === 'wait-notice' && a.class === w.id && a.pr === w.oldest.pr && a.head === w.oldest.head && a.rc === 0 && !undelivered(a));
    if (told.some(a => a.owner === p.escalate_to)) continue;
    const { owner } = liveOwner(w.id, w.owner, told.length);
    const body = `${w.count} waiting · ${w.over} over ${w.target_min} min · oldest #${w.oldest.pr}${w.oldest.head ? ` @${w.oldest.head}` : ''} ${w.oldest.min} min`;
    acts.push({ class: w.id, act: 'wait-notice', pr: w.oldest.pr, head: w.oldest.head, host: null, owner, argv: fill(p.acts['wait-notice']!, { from: p.from, owner, class: w.id, body }) });
  }
  for (const sRow of succession) {
    (sRow as { argv: readonly string[] }).argv = fill(p.acts.succession!, { from: p.from, owner: sRow.to, class: sRow.class, body: sRow.why });
  }
  return {
    at: new Date(nowMs).toISOString(), window_min: p.window_min, total: i.rows.length,
    skipped: { count: Object.values(i.excluded ?? {}).reduce((a, b) => a + b, 0), byClass: i.excluded ?? {} },
    ...(i.excluded && Object.keys(i.excluded).length ? { excluded: i.excluded } : {}), ...(i.waits?.length ? { waits: i.waits } : {}), top, ...(aside.length ? { aside } : {}), first, verify, receivers,
    ...(i.observed ? { observed: i.observed } : {}), consumed, notices, acts, succession, escalate,
  };
}

export const WINDOW_MS = (p: AuditPolicy): number => p.window_min * MIN_MS;
