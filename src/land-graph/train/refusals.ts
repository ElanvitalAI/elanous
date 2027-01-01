// LAND-REFUSAL-PATTERN — the train manager's B4/B5 supervision inside the LAND-TRAIN v2 adaptive layer (graphs/land/train.yaml
// supervisors: loop:train-manager@1 · authority [reroute, repair, hitl]). Pure. No new organ, no new graph: the `adapt` node calls
// {@link superviseRefusals} next to adaptPolicy; numbers and the code → category → R table live in graphs/land/train-situations.yaml
// `refusals:`.
//
// S: 12-06 01시 이후 착지 0~1/h 8시간. 원장엔 같은 사유가 수천 줄(receipt.security-repair 1,559 · receipt.unmeasured 1,555) · 같은
//    head 같은 사유 60회+ · 적응층은 unmeasured-high 로 같은 knob(target_green 0.8→0.85)을 232번 움직였다. 원인은 사람이 찾았다.
// C: 감독자는 신호를 봤지만 ① 사유를 범주로 나누지 않았고 ② 고칠 주인(R)에게 알리지 않았고 ③ 효과를 재지 않아 같은 처방을 반복했다.
// Q: 감독자 권한(reroute · repair · hitl)만으로, 정규식 없이, 사람 없이 «무엇이 반복되나 → 누가 고치나 → 줄었나 → 아니면 위로» 를 돌리려면?
// A: ① 꼴(B4) = 창 안 사유 코드(구조화 필드: cls · event · verdict · 호스트 토큰) 분포 1위가 문턱을 넘으면 범주(YAML 표 · 원장에 남은
//    두뇌 답)로 분해 ② 대안(B5) = 범주별 감독 행동: repair(범주 R 에 신호판 한 줄) · reroute(호스트 범주 = 그 호스트를 배치에서 뺌) ·
//    hitl(창이 지나도 반 이하로 안 줄면 A 의 up → 그 위) ③ 효과 없는 knob 조정 no_effect_after 번 → knob 대신 hitl ④ 상태는 원장이다 —
//    지난 감독 줄(train.supervise)을 읽어 열린 꼴 · 올림 단 · 배운 코드를 안다(런마다 프로세스가 달라도 기억이 이어진다).
//
// 세 얼굴: 관측 = run ledger `train.supervise` 줄 ⊕ <stateRoot>/loop-agents/train-manager/train-supervision.json(KPI) ⊕ 신호판 /
//   판단 근거 = train-situations.yaml refusals ⊕ 두 창의 분포 / 수복과 인계 = R → A 의 up → 그 위(liaison-map) · 모르는 코드 = 두뇌 한 번.
import { createHash } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';
import { join } from 'node:path';
import type { Adjustment } from './adapt.js';
import { loadAuditPolicy } from '../../kit/landing-audit/index.js';
import { waitDoors, waitOf, type WaitDoor, type WaitPolicy } from '../../kit/landing-audit/waits.js';
import type { SelfLever } from '../../kit/elan-organ/self-breach-act.js';
import { appendRxOnce, loadElanLedgerPolicy, rxPath, rxRow, type ElanLedgerPolicy } from '../../kit/elan-ledger/index.js';

export type Row = Record<string, unknown>;
export interface RefusalTable {
  readonly windowMin: number; readonly topN: number; readonly patternMinCount: number; readonly patternMinPrs: number;
  readonly clearedRatio: number; readonly escalateAfterMin: number; readonly noEffectAfter: number; readonly identityRepeatMax: number;
  readonly events: readonly string[]; readonly skipActions: readonly string[]; readonly verdicts: readonly string[]; readonly hostToken: string;
  readonly categories: Readonly<Record<string, { readonly r: string; readonly act: 'repair' | 'reroute'; readonly codes: readonly string[]; readonly organ: string | null }>>;
  readonly crossCheck: readonly string[];
  /** a host-category code seen on at least this many hosts at once is the checker, not the hosts (→ multi_host_category) */
  readonly multiHostAtLeast: number; readonly multiHostCategory: string;
  /** LAND-REFUSAL-TOPN: how many top codes are supervised at once (each its own pattern · its own R) */
  readonly topPatterns: number;
  /** code → ordered `key → known values` that refine it to `<code>:<value>` (`<code>:<key>-<value>` for keys other than reason) —
   *  only listed codes, only known values (an unknown value refines nothing · e.g. runner=fresh) */
  readonly refine: Readonly<Record<string, ReadonlyArray<{ readonly key: string; readonly values: readonly string[] }>>>;
  /** LANDING-WAITS-NOT-REFUSALS: the landing audit's own rule for a wait (one classifier for both) */
  readonly waits?: WaitPolicy;
  /** PR ids carried on an act (the organ's units) */
  readonly actPrsMax: number;
}

const n = (v: unknown, at: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`train-situations: refusals.${at} must be a number`);
  return v;
};
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** The `refusals:` block of train-situations.yaml (parsed YAML object) · undefined block = null (supervision off). */
export function parseRefusalTable(d: Record<string, unknown> | undefined | null): RefusalTable | null {
  if (!d) return null;
  const count = (d.count ?? {}) as Record<string, unknown>;
  const categories: Record<string, { r: string; act: 'repair' | 'reroute'; codes: string[]; organ: string | null }> = {};
  for (const [k, v] of Object.entries((d.categories ?? {}) as Record<string, Record<string, unknown>>)) {
    if (typeof v?.r !== 'string' || !v.r) throw new Error(`train-situations: refusals.categories.${k}.r required`);
    const act = v.act === 'reroute' ? 'reroute' : v.act === 'repair' || v.act === undefined ? 'repair' : null;
    if (!act) throw new Error(`train-situations: refusals.categories.${k}.act must be repair | reroute`);
    categories[k] = { r: v.r, act, codes: strs(v.codes), organ: typeof v.organ === 'string' && v.organ ? v.organ : null };
  }
  if (!Object.keys(categories).length) throw new Error('train-situations: refusals.categories required');
  const mh = (d.multi_host ?? {}) as Record<string, unknown>;
  const multiHostCategory = typeof mh.category === 'string' ? mh.category : '';
  if (!categories[multiHostCategory]) throw new Error('train-situations: refusals.multi_host.category must name a category');
  return {
    windowMin: n(d.window_min, 'window_min'), topN: Math.max(1, Math.trunc(n(d.top_n, 'top_n'))), patternMinCount: n(d.pattern_min_count, 'pattern_min_count'),
    patternMinPrs: n(d.pattern_min_prs, 'pattern_min_prs'), clearedRatio: n(d.cleared_ratio, 'cleared_ratio'),
    escalateAfterMin: n(d.escalate_after_min, 'escalate_after_min'), noEffectAfter: n(d.no_effect_after, 'no_effect_after'),
    identityRepeatMax: n(d.identity_repeat_max, 'identity_repeat_max'),
    events: strs(count.events), skipActions: strs(count.skip_actions), verdicts: strs(count.verdicts),
    hostToken: typeof count.host_token === 'string' ? count.host_token : '', categories, crossCheck: strs(d.cross_check),
    multiHostAtLeast: n(mh.at_least, 'multi_host.at_least'), multiHostCategory, waits: loadAuditPolicy().waits, actPrsMax: n(d.act_prs_max, 'act_prs_max'),
    topPatterns: n(d.top_patterns, 'top_patterns'),
    refine: Object.fromEntries(Object.entries((count.refine ?? {}) as Record<string, Record<string, unknown>>).map(([code, keys]) => [code, Object.entries(keys ?? {}).map(([key, values]) => ({ key, values: strs(values) }))])),
  };
}

/** One row's reason code (structured fields only · no regex) ⊕ the host it names · null = not a refusal row. */
export function codeOf(r: Row, t: RefusalTable): { code: string; host: string | null } | null {
  const ev = typeof r.event === 'string' ? r.event : '';
  if (!t.events.includes(ev)) return null;
  if (typeof r.action === 'string' && t.skipActions.includes(r.action)) return null;
  const cls = typeof r.cls === 'string' ? r.cls : '';
  if (ev === 'decision' && !cls) return null;
  // A successful departure or terminal PR state (merged/closed) is not a refusal. Keep distinct departure causes separate.
  // An explicit hold is an administrative stop, not a fixable refusal: never auto-readied or landed (review-hold contract) —
  // counting it minted «held» x3 into failure-inbox from PRs parked by OP/DIRECTOR (FAIL-STRUCT-B27946AC1F99AD8AB003-3213).
  if (ev === 'train.car-left' && (r.outcome === 'landed' || r.reason === 'landed')) return null;
  if ((ev === 'train.green-intake-skip' || ev === 'train.intake-skip') && (r.why === 'landed' || r.why === 'state MERGED' || r.why === 'state CLOSED')) return null;
  // Explicit owner vetoes are administrative, unlike receipt and review holds.
  if ((ev === 'train.green-intake-skip' || ev === 'train.intake-skip') && !cls && typeof r.why === 'string' && r.why.startsWith('held: ') && r.why !== 'held: draft') return null;
  if (cls === 'landed' || cls === 'state-merged' || cls === 'state-closed' || cls === 'held') return null;
  let code = cls || ev;
  if (ev === 'train.car-left') {
    const reason = r.reason || r.outcome;
    if (typeof reason === 'string' && reason) code = ev + ':' + reason;
  }
  if (ev === 'train.green-intake-skip' && !cls && typeof r.why === 'string' && r.why) code = r.why;
  if (ev === 'train.intake-skip' && !cls && r.why === 'draft') code = 'draft';
  const verdict = typeof r.verdict === 'string' ? r.verdict : '';
  if (!cls && verdict) { if (!t.verdicts.includes(verdict)) return null; code = `${ev}:${verdict}`; }
  let host: string | null = typeof r.host === 'string' && r.host ? r.host : null;
  const words = `${typeof r.why === 'string' ? r.why : ''} ${typeof r.detail === 'string' ? r.detail : ''}`.split(/\s+/u);
  // LAND-REFUSAL-TOPN: a `key=value` token refines the code (e.g. tsc-timeout + reason=slots-unmeasured → tsc-timeout:slots-unmeasured) —
  // the value up to a «(» (runner=stale(land-checks-remote.ts) → stale)
  for (const { key, values } of t.refine[code] ?? []) {
    const w = words.find((x) => x.startsWith(`${key}=`));
    if (!w) continue;
    const v = w.slice(key.length + 1).split('(')[0]!;
    if (values.includes(v)) { code = `${code}:${key === 'reason' ? '' : `${key}-`}${v}`; break; }
  }
  if (t.hostToken) {
    const i = words.indexOf(t.hostToken);
    if (i >= 0 && words[i + 1]) { host = words[i + 1]!; code = t.hostToken; }
  }
  return { code, host };
}

export interface CodeCount { readonly code: string; readonly count: number; readonly prs: number; readonly hosts: readonly string[]; readonly prIds: readonly number[]; readonly sampleWhy?: string }
export interface Window { readonly total: number; readonly top: readonly CodeCount[]; readonly identityRepeats: number;
  /** lines at a door (not refusals): count · oldest · the door's owner */
  readonly waits: readonly WaitDoor[] }

const atMs = (r: Row): number => (typeof r.at === 'string' ? Date.parse(r.at) : NaN);

function intakeSkipCls(car: Record<string, unknown>): string | undefined {
  if (typeof car.reason === 'string' && car.reason) return car.reason;
  const why = typeof car.why === 'string' ? car.why : '';
  if (why === 'draft' || why === 'held: draft') return 'draft';
  if (why === 'state MERGED' || why === 'state CLOSED' || why === 'landed') return undefined;
  if (car.reviewFail === true) return 'review-must-fix';
  if (why.startsWith('review pending before boarding:')) return 'review-wait';
  if (car.lane === 'receipt') return 'no-receipt';
  if (car.lane === 'conflict') return 'merge-conflict';
  if (car.lane === 'repair') return why === 'receipt-security-repair' ? 'receipt.security-repair' : (why || 'receipt-repair');
  if (car.lane === 'unreadable' || why === 'pr unreadable' || why === 'PR head ref unreadable (fetch failed)') return 'pr-unreadable';
  // Suppress only the owner hold itself, not a separate structured failure above.
  if (car.hold && why.startsWith('held: ')) return 'held';
  if (car.lane === 'held' || car.hold) return 'train.hold';
  if (why.startsWith('base ')) return 'non-main-base';
  return undefined;
}

// The queue emits one intake-skip envelope per sweep, with the cause and PR on each omitted car.
function* refusalRows(rows: readonly Row[]): Generator<Row> {
  for (const row of rows) {
    if (row.event !== 'train.intake-skip' || !Array.isArray(row.skipped)) {
      yield row;
      continue;
    }
    for (const car of row.skipped) {
      if (typeof car?.pr === 'number') yield { at: row.at, event: row.event, pr: car.pr, cls: intakeSkipCls(car), why: car.why };
    }
  }
}

/** Rows in [fromMs, toMs) → code distribution (count ↓) ⊕ identity rework (same PR ⊕ head|patch-id ⊕ code beyond the max). */
export function refusalWindow(rows: readonly Row[], fromMs: number, toMs: number, t: RefusalTable): Window {
  const by = new Map<string, { count: number; prs: Set<number>; hosts: Set<string>; sampleWhy: string | null }>();
  const ident = new Map<string, number>();
  let total = 0;
  for (const r of refusalRows(rows)) {
    const ms = atMs(r);
    if (!Number.isFinite(ms) || ms < fromMs || ms >= toMs) continue;
    const c = codeOf(r, t);
    // A wait is a line at a door, not a refusal. Match the code alone too: an intake skip whose why is the code
    // («in-queue») was counted as unclassified-refusal when the sentence did not also match a starts/ends rule,
    // and that recount opened FAIL-STRUCT-0F759371CA807C295B79-1127 again.
    if (!c || waitOf(c.code, '', t.waits) || waitOf(c.code, typeof r.why === 'string' ? r.why : '', t.waits)) continue;
    total++;
    const e = by.get(c.code) ?? { count: 0, prs: new Set<number>(), hosts: new Set<string>(), sampleWhy: null };
    e.count++;
    const prs = typeof r.pr === 'number' ? [r.pr] : Array.isArray(r.cars) ? r.cars.filter((x): x is number => typeof x === 'number') : [];
    for (const p of prs) e.prs.add(p);
    if (c.host) e.hosts.add(c.host);
    if (!e.sampleWhy) {
      const rawWhy = [r.why, r.detail].filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map(x => x.trim()).join(' · ');
      if (rawWhy) e.sampleWhy = rawWhy.slice(0, 160);
    }
    by.set(c.code, e);
    if (typeof r.pr === 'number') {
      const id = `${r.pr}|${typeof r.patch_id === 'string' ? r.patch_id : typeof r.head === 'string' ? r.head : '-'}|${c.code}`;
      ident.set(id, (ident.get(id) ?? 0) + 1);
    }
  }
  let identityRepeats = 0;
  for (const k of ident.values()) if (k > t.identityRepeatMax) identityRepeats += k - t.identityRepeatMax;
  const top = [...by.entries()].map(([code, e]) => ({ code, count: e.count, prs: e.prs.size, hosts: [...e.hosts].sort(), prIds: [...e.prs].sort((a, b) => a - b), ...(e.sampleWhy ? { sampleWhy: e.sampleWhy } : {}) }))
    .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
  return { total, top, identityRepeats, waits: waitDoors(rows, toMs, toMs - fromMs, t.waits) };
}

/** The supervision memory, read back from the run ledger (`train.supervise` lines) — no state file. */
export interface OpenPattern { readonly code: string; readonly category: string; readonly since: number; readonly baseCount: number; readonly step: number; readonly act: string; readonly hosts: readonly string[] }
export interface Memory {
  /** LAND-REFUSAL-TOPN: every open pattern (one per code) in the order they opened · `open` = the first (compat) */
  readonly opens: readonly OpenPattern[];
  readonly open: OpenPattern | null;
  readonly learned: Readonly<Record<string, string>>;
}
export function memoryOf(history: readonly Row[]): Memory {
  const opens = new Map<string, OpenPattern>(); const learned: Record<string, string> = {};
  for (const r of history) {
    if (r.event !== 'train.supervise' || typeof r.code !== 'string') continue;
    const cur = opens.get(r.code);
    if (r.act === 'learn' && typeof r.category === 'string') learned[r.code] = r.category;
    else if (r.act === 'repair' || r.act === 'reroute') {
      if (typeof r.category === 'string' && (r.step === 0 || r.step === undefined))
        opens.set(r.code, { code: r.code, category: r.category, since: atMs(r), baseCount: typeof r.count === 'number' ? r.count : 0, step: 0, act: r.act,
          hosts: Array.isArray(r.hosts) ? r.hosts.filter((h): h is string => typeof h === 'string') : [] });
    } else if (r.act === 'hitl' && cur && typeof r.step === 'number') opens.set(r.code, { ...cur, step: r.step });
    else if (r.act === 'cleared' && cur) opens.delete(r.code);
  }
  const list = [...opens.values()];
  return { opens: list, open: list[0] ?? null, learned };
}

export function classify(code: string, t: RefusalTable, learned: Readonly<Record<string, string>>): string | null {
  for (const [cat, c] of Object.entries(t.categories)) if (c.codes.includes(code)) return cat;
  const l = learned[code];
  return l && t.categories[l] ? l : null;
}

/** Structured next-step routing for a refusal act, naming the exact blocker and required change. */
export interface RefusalNext {
  readonly owner: string;
  readonly blocker: string;
  readonly requiredChange: string;
  /** TM-LEVERS-FROM-REFUSAL-TAXONOMY: the TRAIN-MANAGER lever this class pulls, or null when the row is another owner's Rx. */
  readonly lever?: string | null;
}

/** One supervision act (a ledger line `train.supervise` ⊕ for repair/hitl one signal-board line). */
export interface SuperviseAct {
  readonly act: 'repair' | 'reroute' | 'hitl' | 'cleared' | 'learn';
  readonly code: string; readonly category: string; readonly to: string | null; readonly step: number;
  readonly count: number; readonly prs: number; readonly hosts: readonly string[]; readonly reason: string;
  /** the PRs that carry the code (the land-repair organ's units · act_prs_max) and the organ the category feeds (null = none) */
  readonly prIds?: readonly number[]; readonly organ?: string | null;
  /** Identified blocker and required change for actionable refusal acts (repair | reroute | hitl). */
  readonly next?: RefusalNext;
}

/** TM-LEVERS-FROM-REFUSAL-TAXONOMY: today's five bottlenecks, each a tracked refusal class, and the one TRAIN-MANAGER lever that moves it.
 *  A class with no row here is another owner's Rx (GATE-DESK · GUARDIAN · REVIEW-LOOP · TC) — never a silent miss.
 *    train gap              — a train left with no cars (train.check:red) → order the next eligible cars ahead of the hog
 *    lost bundle            — a bundle that never came back (train.conflict) → the repair lane re-wakes that head
 *    pregate resubmit orphan — the same head asked for a pregate again and nobody took it (no-receipt) → rebind the stalled stack
 *    Win real machine       — a Windows receipt the train is waiting on (win-real-machine-missing) → the repair lane
 *    pre-check capacity     — the pre-tsc pool had no free slot (tsc-timeout:no-free-slot) → order the lane so one car rides */
export const TAXONOMY_LEVER: Readonly<Record<string, 'land-order-pin' | 'land-repair-lane' | 'land-stack-rebind'>> = {
  'train.check:red': 'land-order-pin',
  'train.conflict': 'land-repair-lane',
  'no-receipt': 'land-stack-rebind',
  'win-real-machine-missing': 'land-repair-lane',
  'tsc-timeout:no-free-slot': 'land-order-pin',
};

const REQUIRED_CHANGE_BY_CATEGORY: Readonly<Record<string, (o: { code: string; hosts: readonly string[]; prSuffix: string; organ?: string | null }) => string>> = {
  host: ({ code, hosts }) => `exclude/reroute host(s) ${hosts.join(',') || '(listed)'} from check placement and restore healthy capacity for ${code}`,
  receipt: ({ code, prSuffix }) => `repair receipt verification/re-issuance in gate-desk for ${code}${prSuffix}`,
  judge: ({ code, prSuffix }) => `resolve failing judge/pregate check for ${code}${prSuffix}`,
  review: ({ code, prSuffix }) => `clear blocking review/waiver disposition for ${code}${prSuffix}`,
  code: ({ code, prSuffix, organ }) => `fix checker/ratchet failure for ${code}${organ ? ` via ${organ}` : ''}${prSuffix}`,
  land: ({ code, prSuffix, organ }) => `resolve merge/finisher conflict blocking ${code}${organ ? ` via ${organ}` : ''}${prSuffix}`,
  knob: ({ code }) => `stop ineffective ${code} knob adjustment and remediate the underlying blocker keeping signal elevated`,
};

/** Build a structured {@link RefusalNext} naming the blocker and required change for an actionable act. */
export function identifyRefusalNext(input: {
  act: SuperviseAct['act'];
  code: string;
  category: string;
  to: string | null;
  step: number;
  count: number;
  prs: number;
  hosts: readonly string[];
  prIds?: readonly number[];
  organ?: string | null;
  reason: string;
  sampleWhy?: string;
  categoryOwner?: string | null;
}): RefusalNext | null {
  if (!input.to || input.act === 'cleared' || input.act === 'learn') return null;
  const prSuffix = input.prIds?.length ? ` (PRs #${input.prIds.join(',#')})` : '';
  const scopeParts = [
    input.count > 0 ? `${input.count}×/${input.prs}PR` : '',
    input.hosts.length ? `hosts=${input.hosts.join(',')}` : '',
    input.prIds?.length ? `prs=#${input.prIds.join(',#')}` : '',
  ].filter(Boolean);
  const scope = scopeParts.length ? ` (${scopeParts.join(' · ')})` : '';
  const detail = input.sampleWhy ? ` — ${input.sampleWhy}` : '';
  const blocker = input.category === 'knob'
    ? `${input.code}: ${input.reason}`
    : input.act === 'hitl'
      ? `${input.code}${scope}: ${input.reason}${detail}`
      : `${input.code}${scope}: ${input.sampleWhy || input.reason}`;
  const buildChange = REQUIRED_CHANGE_BY_CATEGORY[input.category];
  const baseChange = buildChange
    ? buildChange({ code: input.code, hosts: input.hosts, prSuffix, organ: input.organ })
    : `triage unclassified refusal ${input.code}, assign category owner, and resolve blocker${prSuffix}`;
  const requiredChange = input.act === 'hitl' && input.category !== 'knob'
    ? `escalate step ${input.step} to ${input.to} (${input.categoryOwner ? `${input.categoryOwner}/` : ''}${input.category} unresolved): ${baseChange}`
    : baseChange;
  const lever = TAXONOMY_LEVER[input.code];
  return { owner: input.to, blocker, requiredChange, ...(lever ? { lever } : {}) };
}
export interface Supervision {
  /** Current leaders, independent of signal-board thresholds and escalation timers. */
  readonly remedies: readonly SuperviseAct[];
  readonly acts: readonly SuperviseAct[];
  /** hosts the reroute moved off placement this run (check.avoid_host) */
  readonly avoidHosts: readonly string[];
  /** knob adjustments that had no effect no_effect_after times in the window — dropped this run (the hitl act names them) */
  readonly droppedSituations: readonly string[];
  readonly kpi: { readonly land_refusal_top1_cleared_1h: number; readonly land_regate_same_identity: number; readonly land_ready_but_zero_ticks: number };
  readonly now: Window;
}

/** «ready but zero»: consecutive latest train.done runs that carried cars and landed none. */
export function readyButZeroRuns(history: readonly Row[]): number {
  let k = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const r = history[i]!;
    if (r.event !== 'train.done') continue;
    const len = (v: unknown) => (Array.isArray(v) ? v.length : 0);
    const cars = len(r.landed) + len(r.culprits) + len(r.sentBack) + len(r.human);
    if (cars === 0) continue;
    if (len(r.landed) > 0) break;
    k++;
  }
  return k;
}

/**
 * B4 ⊕ B5 for one run. `rows` = run ledger ⊕ land ledger (oldest first) · `pendingAdjust` = what adaptPolicy wants this run ·
 * `upOf` = liaison-map actors.<id>.up · `accountable` = the supervisor's address. Order: effect check of the open pattern (cleared ·
 * or one step up when its window passed) → a new top-1 pattern (repair or reroute to its category R) → knob situations that kept
 * firing without effect (dropped · one hitl).
 */
export function superviseRefusals(o: { rows: readonly Row[]; history: readonly Row[]; t: RefusalTable; nowMs: number; accountable: string;
  upOf: (id: string) => string | null; learned?: Readonly<Record<string, string>>; pendingAdjust?: readonly Adjustment[]; signalOf?: (situation: string) => number | null }): Supervision {
  const { t } = o; const w = t.windowMin * 60_000;
  const now = refusalWindow(o.rows, o.nowMs - w, o.nowMs + 1, t);
  const prev = refusalWindow(o.rows, o.nowMs - 2 * w, o.nowMs - w, t);
  const mem = memoryOf(o.history);
  const learned = { ...mem.learned, ...(o.learned ?? {}) };
  const countOf = (code: string) => now.top.find(x => x.code === code)?.count ?? 0;
  const acts: SuperviseAct[] = []; const avoidHosts: string[] = [];
  const isPattern = (c: CodeCount | undefined): c is CodeCount => !!c && c.count >= t.patternMinCount && c.prs >= t.patternMinPrs;
  const up1 = o.upOf(o.accountable) ?? o.accountable;
  const up2 = o.upOf(up1) ?? up1;
  // LAND-REFUSAL-TOPN (12-06 실측: 2위 tsc-timeout 12회/7PR 이 처방 없이 묻힘): every open pattern is checked on its own, and the top
  // `top_patterns` codes each open their own pattern to their own category R.
  const stillOpen: OpenPattern[] = [];
  for (const open of mem.opens) {
    const cur = countOf(open.code);
    if (cur <= open.baseCount * t.clearedRatio) {
      acts.push({ act: 'cleared', code: open.code, category: open.category, to: null, step: open.step, count: cur, prs: 0, hosts: [], reason: `${open.baseCount} → ${cur}` });
    } else if (open.step >= 2 && o.nowMs >= open.since + 3 * t.escalateAfterMin * 60_000) {
      // the top step had its window too: the pattern expires (one line) so the code can be supervised afresh — the open signals stay on the board
      acts.push({ act: 'cleared', code: open.code, category: open.category, to: null, step: open.step, count: cur, prs: 0, hosts: [], reason: `expired at the top step (${open.baseCount} → ${cur})` });
    } else {
      stillOpen.push(open);
      if (open.step < 2 && o.nowMs >= open.since + (open.step + 1) * t.escalateAfterMin * 60_000) {
        const step = open.step + 1; const c = now.top.find(x => x.code === open.code);
        const to = step === 1 ? up1 : up2;
        const reason = `not halved in ${t.escalateAfterMin * step} min (${open.baseCount} → ${cur})`;
        const hosts = c?.hosts ?? [];
        const prIds = c?.prIds.slice(0, t.actPrsMax);
        const cat = t.categories[open.category];
        const next = identifyRefusalNext({
          act: 'hitl', code: open.code, category: open.category, to, step, count: cur, prs: c?.prs ?? 0, hosts,
          ...(prIds ? { prIds } : {}), organ: cat?.organ ?? null, reason,
          ...(c?.sampleWhy ? { sampleWhy: c.sampleWhy } : {}), ...(cat?.r ? { categoryOwner: cat.r } : {}),
        });
        acts.push({ act: 'hitl', code: open.code, category: open.category, to, step, count: cur, prs: c?.prs ?? 0, hosts, reason, ...(prIds ? { prIds } : {}), ...(next ? { next } : {}) });
      }
      // reroute holds while its pattern is open (every run · not only the run that opened it) — closed = the hosts come back
      if (open.act === 'reroute') avoidHosts.push(...open.hosts);
    }
  }
  // a code just halved is not reopened this run · an expired one may reopen at once (fresh supervision of a code that never moved)
  const openCodes = new Set([...stillOpen.map(x => x.code), ...acts.filter(a => a.act === 'cleared' && !a.reason.startsWith('expired')).map(a => a.code)]);
  // The slice limits new leaders. Older patterns outside it still need follow-up, but cannot displace today's top codes.
  const remedies: SuperviseAct[] = [];
  for (const [rank, top] of now.top.slice(0, Math.max(t.topN, t.topPatterns)).entries()) {
    let category = classify(top.code, t, learned) ?? 'unknown';
    // B4: the same host-category code on many hosts at once is the checker (e.g. 12-06 slot probe on every macOS host), not the hosts —
    // rerouting every host away would empty placement; the checker's owner fixes it
    let why = '';
    if (category !== 'unknown' && t.categories[category]!.act === 'reroute' && top.hosts.length >= t.multiHostAtLeast) {
      why = ` · on ${top.hosts.length} hosts at once — the checker, not the hosts`; category = t.multiHostCategory;
    }
    const cat = t.categories[category];
    const act = cat?.act ?? 'repair';
    // LANDING-REFUSAL-TABLE-GAPS: a code with no table row is not a silent `unknown`. It is one incident to the supervisor,
    // carrying the raw code, so the missing row is visible instead of dropped. The structured next (LAND-REPAIR-42858-2) stays.
    const unclassified = !cat;
    const shown = unclassified ? 'unclassified-refusal' : category;
    const to = cat?.r ?? o.accountable;
    const reason = unclassified
      ? `unclassified-refusal ${top.code} · top-${rank + 1} of ${now.total} refusals in ${t.windowMin} min`
      : `top-${rank + 1} of ${now.total} refusals in ${t.windowMin} min${why}`;
    const prIds = top.prIds.slice(0, t.actPrsMax);
    const organ = cat?.organ ?? null;
    const next = identifyRefusalNext({
      act, code: top.code, category: shown, to, step: 0, count: top.count, prs: top.prs, hosts: top.hosts,
      prIds, organ, reason, ...(top.sampleWhy ? { sampleWhy: top.sampleWhy } : {}), ...(cat?.r ? { categoryOwner: cat.r } : {}),
    });
    const candidate: SuperviseAct = { act, code: top.code, category: shown, to, step: 0, count: top.count, prs: top.prs, hosts: top.hosts,
      reason, prIds, organ, ...(next ? { next } : {}) };
    if (rank < t.topN) remedies.push(candidate);
    if (rank >= t.topPatterns || !isPattern(top) || openCodes.has(top.code)) continue;
    acts.push(candidate);
    if (act === 'reroute') avoidHosts.push(...top.hosts);
  }
  // effect check of the knob situations: the same situation adjusted ≥ no_effect_after times in the window while its signal did not drop
  const dropped: string[] = [];
  for (const a of o.pendingAdjust ?? []) {
    if (dropped.includes(a.situation)) continue;
    const past = o.history.filter(r => r.event === 'train.adapt' && r.situation === a.situation && atMs(r) >= o.nowMs - w);
    if (past.length < t.noEffectAfter) continue;
    const firstSignal = typeof past[0]!.signal === 'number' ? past[0]!.signal : null;
    if (firstSignal !== null && a.signal < firstSignal) continue;   // the signal is dropping — the knob works
    dropped.push(a.situation);
    if (!o.history.some(r => r.event === 'train.supervise' && r.act === 'hitl' && r.code === `situation:${a.situation}` && atMs(r) >= o.nowMs - w)) {
      const code = `situation:${a.situation}`;
      const reason = `${a.knob} adjusted ${past.length}× in ${t.windowMin} min without effect (signal ${firstSignal ?? '?'} → ${a.signal}) — the knob is not the cause`;
      const next = identifyRefusalNext({
        act: 'hitl', code, category: 'knob', to: up1, step: 1, count: past.length, prs: 0, hosts: [], reason,
      });
      acts.push({ act: 'hitl', code, category: 'knob', to: up1, step: 1, count: past.length, prs: 0, hosts: [], reason, ...(next ? { next } : {}) });
    }
  }
  const prevTop = prev.top[0];
  const cleared1h = !isPattern(prevTop) || countOf(prevTop.code) <= prevTop.count * t.clearedRatio ? 1 : 0;
  return { acts, remedies, avoidHosts, droppedSituations: dropped, now,
    kpi: { land_refusal_top1_cleared_1h: cleared1h, land_regate_same_identity: now.identityRepeats, land_ready_but_zero_ticks: readyButZeroRuns(o.history) } };
}

/** One taxonomy remedy: the class's own lever pulled, or one Rx row to its owner (cause · due · verify). */
export interface TaxonomyRemedy {
  readonly code: string;
  readonly category: string;
  readonly owner: string;
  readonly lever: string | null;
  readonly pulled: boolean;
  readonly why: string;
  readonly rx: string | null;
}

export interface TaxonomyRemedyPorts {
  /** the three TRAIN-MANAGER levers, keyed by id · a missing lever is a failed pull (the Rx row still names it) */
  readonly levers: Readonly<Record<string, SelfLever>>;
  /** where the Rx ledger is written · the scene passes its universe root */
  readonly stateRoot: string;
  readonly now: Date;
  readonly history?: readonly Row[];
  /** KPI the verify predicate reads (`<kpi> measured`) — the supervision KPI of the hour */
  readonly kpi?: string;
  readonly policy?: ElanLedgerPolicy;
}

const REMEDY_DUE_MIN = 60; // not-policy: one supervision window (train-situations refusals.window_min)

/** Pull the lever a tracked class names, or write one Rx row to the category owner. An unclassified class is a TC defect row.
 *  Claim each (code · hour) before any side effect, including across train processes. A lever that throws is a
 *  failed pull and the row carries the reason. A cleared or learned act is not a bottleneck. */
export function applyTaxonomyRemedies(acts: readonly SuperviseAct[], ports: TaxonomyRemedyPorts): TaxonomyRemedy[] {
  const out: TaxonomyRemedy[] = [];
  const policy = ports.policy ?? loadElanLedgerPolicy();
  const kpi = ports.kpi ?? 'land_refusal_top1_cleared_1h';
  const hourKey = ports.now.toISOString().slice(0, 13);
  const path = rxPath(ports.stateRoot, 'organ', { organ: 'tc' }, policy);
  const dir = join(ports.stateRoot, 'land-graph', 'taxonomy', hourKey);
  const claimFor = (code: string) => join(dir, createHash('sha256').update(code).digest('hex'));
  // Each tick rebuilds candidates from current evidence. An interrupted claim can retry
  // while its cause is still a leader, without reviving a stale PR list or owner.
  for (const act of acts) {
    if (act.act !== 'repair' && act.act !== 'reroute' && act.act !== 'hitl') continue;
    if (!(act.count >= 1)) continue; // no current evidence
    const id = `tm:taxonomy:${act.code}@${hourKey}`;
    const claim = claimFor(act.code);
    // The kernel releases the claim on exit. Only a completed effect leaves a durable skip marker.
    const release = tryAdvisoryFileLock(claim);
    if (!release) continue;
    try {
      if (existsSync(claim + '.done')) continue;
      const remedy = prescribe(act, id);
      if (remedy.pulled || remedy.rx) writeFileSync(claim + '.done', id);
      out.push(remedy);
    } finally { release(); }
  }
  return out;

  function prescribe(act: SuperviseAct, id: string): TaxonomyRemedy {
    const prIds = act.prIds ?? [];
    const lever = act.next?.lever ?? TAXONOMY_LEVER[act.code] ?? null;
    const owner = act.to ?? 'TC';
    const unclassified = act.category === 'unclassified-refusal' || act.category === 'unknown';
    // a row never names its own writer (self_owned_rx) — TRAIN-MANAGER's own miss climbs to TC, the same door a spent lever uses
    const rxOwner = unclassified || owner.toUpperCase() === 'TRAIN-MANAGER' ? 'TC' : owner;
    let pulled = false;
    let why = act.reason;
    if (lever) {
      const fn = ports.levers[lever];
      if (!fn) why = `lever ${lever} not wired`;
      else {
        try {
          const res = fn.pull({ prIds, refusalCode: act.code, trainHistory: ports.history, now: ports.now, flow: { kpi, dir: 'at_least', value: act.count, target: 1 }, actor: 'TRAIN-MANAGER' });
          pulled = res.ok;
          why = res.why;
        } catch (e) { why = `lever threw: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}`; }
      }
    }
    let rx: string | null = null;
    if (!pulled) {
      try {
        const due = new Date(ports.now.getTime() + REMEDY_DUE_MIN * 60_000).toISOString();
        const symptom = `${act.code} · ${act.category} · ${act.count}x/${act.prs}PR · ${prIds.map(n => `#${n}`).join(', ')} · ${why}`.slice(0, 600);
        const door = (lever ? `lever ${lever} did not move ${act.code}: ${why}` : `${rxOwner} owns ${act.category}: ${act.next?.requiredChange ?? act.reason}`).slice(0, 900);
        const row = rxRow({ id, elan: 'train-manager', kpi, symptom, actor: rxOwner, door, due, verify: `${kpi} measured` }, ports.now, policy);
        appendRxOnce(path, [row], () => ({ organ: 'tc', owner: rxOwner, code: act.code, category: act.category, ...(lever ? { lever } : {}) }));
        rx = id;
      } catch (e) { why = `${why} · rx write failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}`; }
    }
    return { code: act.code, category: act.category, owner: rxOwner, lever, pulled, why, rx };
  }
}

/** The board line for a repair / hitl act (data only — the receptor decides what to do). */
export function actDetail(a: SuperviseAct, accountable: string, w: Window, topN: number): string {
  const rest = w.top.slice(0, topN).map(x => `${x.code} ${x.count}(${x.prs}PR)`).join(' · ');
  const nextLine = a.next ? ` · 차단 ${a.next.blocker} · 필요 변경 ${a.next.requiredChange}` : '';
  return `[착지 열차 감독 ${a.act}] ${a.code} ${a.count}회 · PR ${a.prs} · 범주 ${a.category}${a.hosts.length ? ` · 호스트 ${a.hosts.join(',')}` : ''}`
    + ` · A ${accountable}${a.step ? ` · 올림 ${a.step}단` : ''} · ${a.reason}${nextLine} · 상위: ${rest}`;
}

/** The land-repair organ hand-off (대표 12-06 10:1x «열차 감독 결과 = 캡틴 엘란 기관의 판단 재료»): the PRs the supervisor routed to
 *  `organ` — the latest `train.supervise` act per code that names it and is not `cleared` (run ledger text) · one PR = one unit
 *  (earliest since wins). Pure — the organ's fact adapter (kit/elan-organ/sources.ts · wired by the organs-live slice) reads it. */
export function supervisedUnits(trainLedgerText: string, organ: string): { id: string; since: string }[] {
  const latest = new Map<string, { act: string; at: string; prIds: number[]; organ: string | null }>();
  for (const l of trainLedgerText.split('\n')) {
    if (!l) continue;
    try {
      const r = JSON.parse(l) as Row;
      if (r.event !== 'train.supervise' || typeof r.code !== 'string' || typeof r.act !== 'string' || typeof r.at !== 'string') continue;
      if (r.act === 'learn' || r.act === 'error') continue;
      const prev = latest.get(r.code);
      const prIds = Array.isArray(r.prIds) ? r.prIds.filter((x): x is number => typeof x === 'number') : prev?.prIds ?? [];
      latest.set(r.code, { act: r.act, at: r.at, prIds, organ: typeof r.organ === 'string' ? r.organ : prev?.organ ?? null });
    } catch { /* a torn line is skipped */ }
  }
  const since = new Map<number, string>();
  for (const r of latest.values()) {
    if (r.act === 'cleared' || r.organ !== organ) continue;
    for (const pr of r.prIds) if (!since.has(pr) || since.get(pr)! > r.at) since.set(pr, r.at);
  }
  return [...since.entries()].map(([pr, at]) => ({ id: String(pr), since: at }));
}
