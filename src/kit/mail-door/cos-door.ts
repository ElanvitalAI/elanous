// kit/mail-door · COS 문 — OP 앞 우편 3단 (대표 11-30 08:1x «메일 주도도 COS 로 바뀌어야 하지 않나» · LOOP-TAB-PARITY 다음 걸음).
//
// S: 11-30 08:03 OP's last 40 mails: 18 from the steward, the rest mostly news (info · status · report · coord) that OP must ack
//    one by one — every one of them a wake or a queue row on the seat that should only decide.
// C: the arrival router already gives each OP mail a structured verdict (steward-mail.yaml: wake-now crown · p0 · hand · decision
//    · hq-reason / digest / record-only) — but every verdict still landed in OP's box, and the steward only folded it later.
// A: at the msg store's one write path, a post to the door seat (OP) whose router verdict is NOT wake-now goes to the steward's
//    box (COS) instead — `forwarded-from:OP` ⊕ `door-tier:routine` on the row. Wake-now mail (① 긴급 · ② 중요) goes to OP as
//    before (COS reads OP's queue and follows with its decision card). fail-open: the steward's last tick older than
//    stale_after_min → OP as before.
// 세 얼굴: 관측 = the row refs ⊕ debug.log msg.cos-door {tier, into, stale} / 판단 근거 = graphs/policies/cos-door.yaml ⊕ the router
//   verdict (structured fields only) / 수복과 인계 = fail-open to OP · the steward folds / briefs the forwarded rows into OP's cards.
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { loadCosCapacity } from '../cos-capacity/index.js';
import { firstClassReason, type FirstClassInput } from '../first-class-lane/index.js';

export const COS_DOOR_FILE = resolve(import.meta.dir, '../../../graphs/policies/cos-door.yaml');
export const DOOR_TIER_REF = 'door-tier:';
/** kit/mail-route/upward-mail.ts (b): parked for the HQ's 30-min digest card by op-machine-digest.ts — the COS door passes it. */
export const UPWARD_CARD_REF = 'upward:fold';

export interface SignalOwnerBatchPolicy {
  readonly ownerA: string;
  readonly subscriptionHandAssign: string;
  readonly opResponsibilities: readonly string[];
  readonly primaryQuestionOwners: readonly string[];
  readonly fallbackOwner: string;
  readonly decisionEscalateAfterMin: number;
  readonly batchWindowMin: number;
  readonly loopBusKinds: readonly string[];
  readonly immediateWakeReasons: readonly string[];
  readonly kpiTargets: {
    readonly opInboundPerHourMax: number;
    readonly mailTriggerTurnRatioMax: number;
  };
  readonly ceoBaselines: {
    readonly opInboundPerHour: number;
    readonly mailTriggerTurnRatio: number;
  };
}

export interface CosDoorPolicy {
  readonly seat: string; readonly steward: string; readonly stewardAgent: string; readonly staleAfterMs: number; readonly passSenders: ReadonlySet<string>; readonly urgentReasons: ReadonlySet<string>; readonly importantReasons: ReadonlySet<string>;
  /** AUD-SUP-REPRESENTATIVE: a space representative's non-urgent mail = the door seat's 체계 회의 agenda — never the steward's box
   *  (empty = no agenda lane). `keepRefPrefixes`: its mail carrying one of these refs takes the normal tiers (the SUP card → ② ). */
  readonly agenda: { readonly senders: ReadonlySet<string>; readonly keepRefPrefixes: readonly string[] };
  /** OP-SIGNAL-OWNER-BATCH: unified liaison/routing/wake batching contract (optional for legacy minimal fixtures). */
  readonly signalOwnerBatch?: SignalOwnerBatchPolicy;
  /** COS-LOOP-V4 (DECISION-TIERS §11 «COS 틱이 N분 멈추면 일급·대표 원문은 COS 없이 OP 직행(유실 0)»): `first-class` = while the
   *  steward is stale only a first-class mail (kit/first-class-lane) passes to the seat — the rest waits in the steward's box
   *  (`door-tier:held` · read when it ticks again); stale past `staleOpenAfterMs` (or never ticked) → every row as addressed (the
   *  old fail-open · the last safety). `open` (absent) = the old fail-open at once. */
  readonly staleMode?: 'first-class' | 'open';
  readonly staleOpenAfterMs?: number;
  /** OP-ELAN-TERMINAL-RETIRE T3b (대표 12-09 08:5x «eln OP 탭 은퇴»): who reads the seat's box. `tab` (absent) = a seat tab (today) ·
   *  `organ` = no tab reads it — every row that stayed at the seat for the tab (① urgent non-crown · an unknown wake-now · no
   *  router verdict) goes to the steward (`door-tier:urgent` · the organ's captain intake); only crown mail (⊕ the pass senders'
   *  cards and the stale-steward first-class lane) stays in the seat box = the Director's box (Claude OP · `eln msg list --to OP`). */
  readonly seatReader?: 'tab' | 'organ';
  /** FED-HEALTH-JOINT-LEDGER (대표 12-13 08:2x): `health_exempt: fed-health-ledger` — a post to the seat whose refs name a federation
   *  health event (graphs/policies/fed-health-ledger.yaml classes · `incident:<key>` or `fed-health:<class>`) is never folded into the
   *  steward's box: it stays with the Director (KPI breach unacted · coordinator contract breach · saturation · release mismatch ·
   *  misjudged diagnosis were folded into one COS line on 12-12 while OP and Claude OP never saw them). */
  readonly healthExempt?: { readonly classOf: (refs: readonly string[]) => string | null };
}

const up = (v: unknown): string => (typeof v === 'string' ? v.trim().toUpperCase() : '');
const SEAT = /^[A-Z][A-Z0-9_-]{0,63}$/u;

/** Parse the table · null = refused (the door stays open: every post as addressed). Pure. */
export function cosDoorPolicyFrom(raw: unknown): CosDoorPolicy | null {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const seat = up(o.seat); const steward = up(o.steward);
  const agent = typeof o.steward_agent === 'string' && /^[a-z][a-z0-9-]{0,62}$/u.test(o.steward_agent) ? o.steward_agent : '';
  const stale = typeof o.stale_after_min === 'number' && o.stale_after_min > 0 && o.stale_after_min <= 24 * 60 ? o.stale_after_min : 0;
  if (o.version !== 1 || !SEAT.test(seat) || !SEAT.test(steward) || seat === steward || !agent || !stale) return null;
  const pass = Array.isArray(o.pass_senders) ? o.pass_senders.map(up).filter((s) => SEAT.test(s)) : [];
  const words = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim().toLowerCase()) : []);
  const urgent = words(o.urgent_reasons); const important = words(o.important_reasons);
  if (!urgent.length || important.some((r) => urgent.includes(r))) return null;
  const ag = o.agenda && typeof o.agenda === 'object' && !Array.isArray(o.agenda) ? o.agenda as Record<string, unknown> : {};
  const agendaSenders = Array.isArray(ag.senders) ? ag.senders.map(up).filter((s) => SEAT.test(s) && s !== seat && s !== steward) : [];
  const keep = Array.isArray(ag.keep_ref_prefixes) ? ag.keep_ref_prefixes.filter((x): x is string => typeof x === 'string' && /^[a-z][a-z0-9-]{0,62}$/u.test(x)) : [];
  const signalOwnerBatch = parseSignalOwnerBatch(o.signal_owner_batch);
  const openAfter = typeof o.stale_open_after_min === 'number' && o.stale_open_after_min > stale && o.stale_open_after_min <= 24 * 60 ? o.stale_open_after_min : null;
  const staleMode = o.stale_mode === 'first-class' && openAfter !== null ? 'first-class' as const : 'open' as const;
  return { seat, steward, stewardAgent: agent, staleAfterMs: stale * 60_000, passSenders: new Set([seat, steward, ...pass]), urgentReasons: new Set(urgent), importantReasons: new Set(important),
    agenda: { senders: new Set(agendaSenders), keepRefPrefixes: keep },
    ...(signalOwnerBatch ? { signalOwnerBatch } : {}),
    staleMode, ...(staleMode === 'first-class' ? { staleOpenAfterMs: openAfter! * 60_000 } : {}),
    ...(o.seat_reader === 'organ' ? { seatReader: 'organ' as const } : {}),
    ...(o.health_exempt === 'fed-health-ledger' ? healthExemptFrom() : {}) };
}

/** FED-HEALTH-JOINT-LEDGER: the health matcher over graphs/policies/fed-health-ledger.yaml (lazy — the light CLI lanes that only
 *  import this module never load it) · {} = the table is unreadable (no exemption · the door folds as before). */
function healthExemptFrom(): { healthExempt?: NonNullable<CosDoorPolicy['healthExempt']> } {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fh = require('../fed-health-ledger/index.js') as typeof import('../fed-health-ledger/index.js');
    const policy = fh.readFedHealthPolicy();
    return policy ? { healthExempt: { classOf: (refs) => fh.fedHealthDoorClass(policy, refs) } } : {};
  } catch { return {}; }
}

function parseSignalOwnerBatch(raw: unknown): SignalOwnerBatchPolicy | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const s = raw as Record<string, unknown>;
  const ownerA = up(s.owner_a);
  const subscriptionHandAssign = up(s.subscription_hand_assign);
  const fallbackOwner = up(s.fallback_owner);
  const seats = (v: unknown): string[] => (Array.isArray(v) ? v.map(up).filter((x) => SEAT.test(x)) : []);
  const words = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim().toLowerCase()) : []);
  const posNum = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v !== 0 ? v : null);
  const primaryQuestionOwners = seats(s.primary_question_owners);
  const opResponsibilities = words(s.op_responsibilities);
  const loopBusKinds = words(s.loop_bus_kinds);
  const immediateWakeReasons = words(s.immediate_wake_reasons);
  const escalateMin = posNum(s.decision_escalate_after_min);
  const batchMin = posNum(s.batch_window_min);
  const targets = s.kpi_targets && typeof s.kpi_targets === 'object' && !Array.isArray(s.kpi_targets) ? s.kpi_targets as Record<string, unknown> : {};
  const baselines = s.ceo_baselines && typeof s.ceo_baselines === 'object' && !Array.isArray(s.ceo_baselines) ? s.ceo_baselines as Record<string, unknown> : {};
  const capacity = s.kpi_targets === 'cos-capacity' ? loadCosCapacity().budget : null;
  const opMax = capacity?.op_inbound_per_hour_max ?? posNum(targets.op_inbound_per_hour_max);
  const ratioMax = capacity?.mail_trigger_turn_ratio_max ?? posNum(targets.mail_trigger_turn_ratio_max);
  const baseIn = posNum(baselines.op_inbound_per_hour);
  const baseRatio = posNum(baselines.mail_trigger_turn_ratio);
  if (
    !SEAT.test(ownerA) || !SEAT.test(subscriptionHandAssign) || !SEAT.test(fallbackOwner)
    || primaryQuestionOwners.length === 0 || opResponsibilities.length === 0
    || loopBusKinds.length === 0 || immediateWakeReasons.length === 0
    || escalateMin === null || batchMin === null
    || opMax === null || ratioMax === null || baseIn === null || baseRatio === null
  ) return undefined;
  return {
    ownerA,
    subscriptionHandAssign,
    opResponsibilities,
    primaryQuestionOwners,
    fallbackOwner,
    decisionEscalateAfterMin: escalateMin,
    batchWindowMin: batchMin,
    loopBusKinds,
    immediateWakeReasons,
    kpiTargets: { opInboundPerHourMax: opMax, mailTriggerTurnRatioMax: ratioMax },
    ceoBaselines: { opInboundPerHour: baseIn, mailTriggerTurnRatio: baseRatio },
  };
}

let cache: { key: string; policy: CosDoorPolicy | null } | null = null;
/** The shipped table (cached by mtime) · null = none / refused. Never throws. */
export function readCosDoorPolicy(file = COS_DOOR_FILE): CosDoorPolicy | null {
  try {
    const key = `${file}@${statSync(file).mtimeMs}`;
    if (cache?.key === key) return cache.policy;
    const policy = cosDoorPolicyFrom(parseYaml(readFileSync(file, 'utf8')));
    cache = { key, policy };
    return policy;
  } catch { return null; }
}

/** The steward's last tick age (state.json lastTickAt ⊕ last-tick.json at) · null = none / unreadable. */
export function stewardTickAgeMs(stateRoot: string, agentId: string, nowMs: number): number | null {
  const at = (file: string, field: string): number => {
    try { const v = (JSON.parse(readFileSync(join(stateRoot, 'loop-agents', agentId, file), 'utf8')) as Record<string, unknown>)[field]; return typeof v === 'string' ? Date.parse(v) : Number.NaN; }
    catch { return Number.NaN; }
  };
  const last = Math.max(...[at('state.json', 'lastTickAt'), at('last-tick.json', 'at')].filter(Number.isFinite), Number.NEGATIVE_INFINITY);
  return Number.isFinite(last) ? Math.max(0, nowMs - last) : null;
}

/** The structured fields the door reads (the first-class rule reads kind · intent · priority · crown · origin · deadline — never the body). */
export interface CosDoorPost extends Omit<FirstClassInput, 'refs'> { readonly from: string; readonly to: string; readonly refs?: readonly string[] | null }
export type CosDoorVerdict =
  | { readonly action: 'pass'; readonly why: string }
  /** held = COS-LOOP-V4: the steward is stale (stale_mode first-class) — the row waits in its box until it ticks again (lost 0). */
  | { readonly action: 'steward'; readonly to: string; readonly tier: 'urgent' | 'important' | 'routine' | 'held' }
  /** AUD-SUP-REPRESENTATIVE: stays at the door seat, folded into its 30-min card (ref `upward:fold` ⊕ `door-tier:agenda`). */
  | { readonly action: 'agenda'; readonly why: string }
  | { readonly action: 'open'; readonly why: string };

/**
 * Pure: where one post goes. `routerVerdict` = the arrival router's structured verdict for the mail (null = no verdict → pass).
 * `stewardAgeMs` = the steward's last tick age (null = unknown → fail-open).
 */
export function cosDoorVerdict(p: CosDoorPolicy, post: CosDoorPost, router: { readonly verdict: 'wake-now' | 'digest' | 'record-only'; readonly reason: string } | null, stewardAgeMs: number | null): CosDoorVerdict {
  if (up(post.to) !== p.seat) return { action: 'pass', why: 'not the door seat' };
  if (p.passSenders.has(up(post.from))) return { action: 'pass', why: 'pass sender' };
  if ((post.refs ?? []).some((r) => r.startsWith(DOOR_TIER_REF))) return { action: 'pass', why: 'already through the door' };
  // UPWARD-MAIL (b) — a sub-coordinator's non-decision mail already belongs to the HQ's 30-min card (upward-mail.yaml)
  if ((post.refs ?? []).includes(UPWARD_CARD_REF)) return { action: 'pass', why: "the HQ's 30-min card" };
  // T3b organ mode: crown mail stays in the seat box = the Director's box (it is never folded into a captain's queue)
  const organ = p.seatReader === 'organ';
  if (organ && (router?.reason.toLowerCase() === 'crown' || firstClassReason({ ...post, refs: post.refs ?? [] }) === 'crown')) return { action: 'pass', why: 'crown → Director (seat box)' };
  // FED-HEALTH-JOINT-LEDGER: a federation health event (and every OP line of the joint ledger) is never folded — Director's box
  const health = p.healthExempt?.classOf(post.refs ?? []) ?? null;
  if (health) return { action: 'pass', why: `fed-health ${health} → Director (never folded)` };
  if (router === null && !organ) return { action: 'pass', why: 'no router verdict' };
  const reason = (router?.reason ?? '').toLowerCase();
  // ① urgent → OP at once · a wake-now reason the table does not name → OP (conservative) · organ mode: no tab reads OP → the
  // steward's box at once (door-tier:urgent) — the stale-steward rules below still keep first-class mail with the Director
  const urgent = router === null || (router.verdict === 'wake-now' && (p.urgentReasons.has(reason) || !p.importantReasons.has(reason)));
  if (urgent && !organ) return { action: 'pass', why: `urgent (${reason})` };
  // AUD-SUP-REPRESENTATIVE (대표 11-30 10:3x): a space representative's decision requests are the HQ's 체계 회의 agenda — not a person's
  // question in the steward's box (11 SUPERVISOR-AUDITOR → COS requests sat unanswered) · its own slot card keeps the tiers
  const keep = (post.refs ?? []).some((r) => p.agenda.keepRefPrefixes.some((k) => r === k || r.startsWith(`${k}:`)));
  if (!urgent && p.agenda.senders.has(up(post.from)) && !keep) return { action: 'agenda', why: `agenda (${up(post.from)} · ${reason || router!.verdict})` };
  const tier = urgent ? 'urgent' : router!.verdict === 'wake-now' ? 'important' : 'routine';
  if (stewardAgeMs === null || stewardAgeMs > p.staleAfterMs) {
    const why = stewardAgeMs === null ? 'steward never ticked' : `steward stale ${Math.round(stewardAgeMs / 60_000)}m`;
    // COS-LOOP-V4: a stale steward → first-class ⊕ crown straight to the seat · the rest waits in the steward's box (lost 0) ·
    // past stale_open_after_min (or never ticked) → the old fail-open
    if (p.staleMode === 'first-class' && stewardAgeMs !== null && stewardAgeMs <= (p.staleOpenAfterMs ?? 0)) {
      const fc = firstClassReason({ ...post, refs: post.refs ?? [] });
      return fc ? { action: 'pass', why: `first-class ${fc} (${why})` } : { action: 'steward', to: p.steward, tier: 'held' };
    }
    return { action: 'open', why };
  }
  return { action: 'steward', to: p.steward, tier };
}
