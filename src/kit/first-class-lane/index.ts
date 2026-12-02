// OP-FIRST-CLASS-DECISION-LANE (0.4.4 P0 · 대표 12-02 14:3x «우선순위가 바뀌어서라도 해야 하는 결정들») — one rule for «is this mail
// a first-class decision» that every intake door of a coordinator asks (TUI producer · OP pulse batch · mail adapter · proxy lane).
//
// S: eln OP's crown words, decision cards and P0 incidents rode the same lanes as 473 «needs action» digest rows — the COS capacity
//    calibration never arrived, a failed turn (08:00 auth) gave its mail up for the process, proxy info posts waited for a digest.
// C: structured fields only (kind · intent · priority · crownDirective · origin · refs · deadline) — never the body; the running
//    turn is never cut.
// Q: which mail is first-class, why, and when is it overdue?
// A: graphs/policies/first-class-decision-lane.yaml ⊕ these pure functions. Missing / unreadable file = the defaults below.
//
// 세 얼굴: 관측 = each door logs the reason (`tui.queue first-class` · `first-class-overdue`) / 판단 근거 = the YAML /
//          수복과 인계 = a first-class mail is never folded, batched, held behind the pulse, or given up on a failed turn; an overdue
//          one is the hook of the COS escalation card path.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

export const FIRST_CLASS_LANE_PATH = join(import.meta.dir, '../../../graphs/policies/first-class-decision-lane.yaml');

export type FirstClassReason = 'crown' | 'incident' | 'card' | 'deadline';

export interface FirstClassPolicy {
  readonly priorityMin: number;
  readonly incidentKinds: readonly string[];
  readonly cardRefPrefixes: readonly string[];
  readonly cardKinds: readonly string[];
  readonly cardIntents: readonly string[];
  readonly decisionKinds: readonly string[];
  readonly handleWithinMs: number;
  /** OP-TURN-KPI-FIRST ① — the order first-class items start in (first = first) · a reason not listed goes last. */
  readonly reasonOrder: readonly FirstClassReason[];
}

/** The values the YAML ships with — used when the file is missing or unreadable. */
export const FIRST_CLASS_DEFAULTS: FirstClassPolicy = {
  priorityMin: 1, // not-policy: fallback copy of first-class-decision-lane.yaml
  incidentKinds: ['incident', 'alert', 'release-stop', 'urgent', 'interrupt'],
  cardRefPrefixes: ['lane:first-class', 'incident:op-phase-calibration:', 'decision-card:', 'phase-calibration:', 'calibration:'],
  cardKinds: ['decision-card', 'phase-calibration'],
  cardIntents: ['decision'],
  decisionKinds: ['decision', 'consult'],
  handleWithinMs: 15 * 60_000, // not-policy: fallback copy of first-class-decision-lane.yaml
  reasonOrder: ['crown', 'incident', 'card', 'deadline'], // not-policy: fallback copy of first-class-decision-lane.yaml
};

const strs = (v: unknown, d: readonly string[]): readonly string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string') ? v.map((x) => x.trim().toLowerCase()) : d;

export function parseFirstClassPolicy(text: string): FirstClassPolicy {
  const y = (parse(text) ?? {}) as Record<string, unknown>;
  const d = FIRST_CLASS_DEFAULTS;
  const n = (v: unknown, dv: number): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : dv);
  return {
    priorityMin: n(y.priority_min, d.priorityMin),
    incidentKinds: strs(y.incident_kinds, d.incidentKinds),
    cardRefPrefixes: strs(y.card_ref_prefixes, d.cardRefPrefixes),
    cardKinds: strs(y.card_kinds, d.cardKinds),
    cardIntents: strs(y.card_intents, d.cardIntents),
    decisionKinds: strs(y.decision_kinds, d.decisionKinds),
    handleWithinMs: n(y.handle_within_minutes, d.handleWithinMs / 60_000) * 60_000,
    reasonOrder: (() => {
      const known: readonly FirstClassReason[] = ['crown', 'incident', 'card', 'deadline'];
      const list = strs(y.reason_order, d.reasonOrder).filter((r): r is FirstClassReason => (known as readonly string[]).includes(r));
      return list.length ? [...new Set(list)] : d.reasonOrder;
    })(),
  };
}

let cache: { at: number; policy: FirstClassPolicy } | null = null;
/** The policy (cached 60 s · fail-open to the defaults). */
export function loadFirstClassPolicy(path: string = FIRST_CLASS_LANE_PATH, nowMs = Date.now()): FirstClassPolicy {
  if (path === FIRST_CLASS_LANE_PATH && cache && nowMs - cache.at < 60_000) return cache.policy;
  let policy = FIRST_CLASS_DEFAULTS;
  try { policy = parseFirstClassPolicy(readFileSync(path, 'utf8')); } catch { policy = FIRST_CLASS_DEFAULTS; }
  if (path === FIRST_CLASS_LANE_PATH) cache = { at: nowMs, policy };
  return policy;
}
export function resetFirstClassPolicyCacheForTest(): void { cache = null; }

/** The structured ledger fields the rule reads (never the body). */
export interface FirstClassInput {
  readonly kind?: string | null;
  readonly intent?: string | null;
  /** Ledger scale: urgent 2 · p0 1 · normal 0/absent. */
  readonly priority?: number | null;
  readonly crownDirective?: string | null;
  readonly origin?: { readonly kind?: string | null; readonly delegatedByCrown?: boolean | null } | null;
  readonly fromKind?: string | null;
  readonly refs?: readonly string[] | null;
  readonly deadlineAt?: string | null;
}

const low = (v: string | null | undefined): string => (v ?? '').trim().toLowerCase();

/** Pure: the reason this mail is a first-class decision, or null (the ordinary lanes). */
export function firstClassReason(m: FirstClassInput, policy: FirstClassPolicy = loadFirstClassPolicy()): FirstClassReason | null {
  if ((typeof m.crownDirective === 'string' && m.crownDirective.trim() !== '') || m.origin?.kind === 'human'
    || m.origin?.delegatedByCrown === true || m.fromKind === 'human') return 'crown';
  const kind = low(m.kind);
  const intent = low(m.intent);
  if ((typeof m.priority === 'number' && m.priority >= policy.priorityMin) || policy.incidentKinds.includes(kind)) return 'incident';
  const refs = (m.refs ?? []).map((r) => r.trim().toLowerCase());
  if (policy.cardKinds.includes(kind) || policy.cardIntents.includes(intent) || refs.some((r) => policy.cardRefPrefixes.some((p) => r.startsWith(p)))) return 'card';
  const deadline = typeof m.deadlineAt === 'string' && m.deadlineAt.trim() !== '' && Number.isFinite(Date.parse(m.deadlineAt));
  if (deadline && (policy.decisionKinds.includes(kind) || policy.decisionKinds.includes(intent))) return 'deadline';
  return null;
}

/** OP-TURN-KPI-FIRST ① — the start rank of a first-class reason (0 = first) · unlisted → after every listed reason. */
export function firstClassRank(reason: FirstClassReason, policy: FirstClassPolicy = loadFirstClassPolicy()): number {
  const i = policy.reasonOrder.indexOf(reason);
  return i < 0 ? policy.reasonOrder.length : i;
}

export const isFirstClassMail = (m: FirstClassInput, policy?: FirstClassPolicy): boolean => firstClassReason(m, policy) !== null;

/** Pure: when a first-class mail is due to be handled — its own deadline or arrival + handle_within, whichever is first. */
export function firstClassHandleBy(arrivedAtMs: number, deadlineAt?: string | null, policy: FirstClassPolicy = loadFirstClassPolicy()): number {
  const own = typeof deadlineAt === 'string' ? Date.parse(deadlineAt) : Number.NaN;
  const lane = arrivedAtMs + policy.handleWithinMs;
  return Number.isFinite(own) ? Math.min(own, lane) : lane;
}
