// SIDETAB-TWO-MARKS (대표 11-24 14:0x): every seat row carries TWO marks — slot 1 = activity, slot 2 = attention.
//   slot 1: 🟢 working · ⚪ idle · 🔴 failed/exited-bad · 🟤 stalled
//   slot 2: ✋ a PERSON (대표 · OP) must act · ✉N unread mail · ⏳ waiting on another party (a seat · DSP · a timer) · blank
// A seat blocked on a person is «⚪✋» (idle, but waiting for a human) and sorts first in its group. Codes only: the marks come
// from the seat state the pane's eln published (SEAT-STATE-ENUM), its detail code, the ✋ ledger rung and the mail badge —
// never from screen text.
// HAND-RAISE-SEMANTICS (대표 11-30 16:3x): which code means a person is ONE table — graphs/policies/seat-marks.yaml. Before it every
// reported BLOCKED read ✋ (DEPENDENCY_WAIT · OWNER_UNKNOWN · plan-limit included): els ✋ 11 while the ledger OP reads had 5 open.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { BLOCK_REASONS, type BlockReason, type SeatState } from '../agent-events/protocol.js';

export const SEAT_MARKS_POLICY_FILE = join(import.meta.dir, '../../graphs/policies/seat-marks.yaml');

export interface SeatMarksPolicy {
  /** BLOCKED with these codes → ✋ (unless `policyDetails` names the detail). */
  readonly personReasons: ReadonlySet<BlockReason>;
  /** BLOCKED detail → the owner that answers it on its own tick (⏳ owner). */
  readonly policyDetails: ReadonlyMap<string, string>;
  /** BLOCKED code → who answers it (`ledger` = the seat's open ✋ holder). */
  readonly waitReasons: ReadonlyMap<BlockReason, string>;
  /** An open ✋ at one of these rungs reads ✋ whatever the code. */
  readonly personRungs: ReadonlySet<string>;
}

/** The built-in table — the same as graphs/policies/seat-marks.yaml; used when the file is missing or broken. */
export const DEFAULT_SEAT_MARKS_POLICY: SeatMarksPolicy = {
  personReasons: new Set<BlockReason>(['HUMAN_DECISION', 'APPROVAL_PENDING', 'TOOL_DENIED']),
  policyDetails: new Map([['plan-limit', 'DSP'], ['seat-cap-limit', 'DSP']]),
  waitReasons: new Map<BlockReason, string>([['DEPENDENCY_WAIT', 'ledger'], ['PROVIDER_ERROR', 'GUARDIAN'], ['OWNER_UNKNOWN', 'DSP'], ['NO_WORK', 'DSP']]),
  personRungs: new Set(['DIRECTOR', 'OP', 'CEO', 'CLAUDE-OP']),
};

const isReason = (v: unknown): v is BlockReason => typeof v === 'string' && (BLOCK_REASONS as readonly string[]).includes(v);
const word = (v: unknown): string | null => (typeof v === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(v.trim()) ? v.trim() : null);

/** The policy from a parsed YAML document — each key that is missing or malformed keeps its built-in value. */
export function seatMarksPolicyFrom(doc: unknown): SeatMarksPolicy {
  const o = (doc && typeof doc === 'object' ? doc : {}) as Record<string, unknown>;
  const list = <T>(v: unknown, ok: (x: unknown) => x is T): T[] | null => (Array.isArray(v) && v.every(ok) ? v : null);
  const map = (v: unknown): [string, string][] | null => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const rows = Object.entries(v as Record<string, unknown>).map(([k, val]) => [k, word(val)] as const);
    return rows.every(([, val]) => val !== null) ? rows.map(([k, val]) => [k, val!]) : null;
  };
  const person = list(o.person_reasons, isReason);
  const details = map(o.policy_details);
  const waits = map(o.wait_reasons);
  const rungs = list(o.person_rungs, (x): x is string => word(x) !== null);
  return {
    personReasons: person ? new Set(person) : DEFAULT_SEAT_MARKS_POLICY.personReasons,
    policyDetails: details ? new Map(details) : DEFAULT_SEAT_MARKS_POLICY.policyDetails,
    waitReasons: waits && waits.every(([k]) => isReason(k)) ? new Map(waits as [BlockReason, string][]) : DEFAULT_SEAT_MARKS_POLICY.waitReasons,
    personRungs: rungs ? new Set(rungs.map((r) => r.toUpperCase())) : DEFAULT_SEAT_MARKS_POLICY.personRungs,
  };
}

let cached: { at: number; policy: SeatMarksPolicy } | null = null;
/** graphs/policies/seat-marks.yaml, re-read at most once a minute (the marks are drawn on every frame). Never throws. */
export function readSeatMarksPolicy(now = Date.now()): SeatMarksPolicy {
  if (cached && now - cached.at < 60_000) return cached.policy;
  let policy = DEFAULT_SEAT_MARKS_POLICY;
  try { policy = seatMarksPolicyFrom(parseYaml(readFileSync(SEAT_MARKS_POLICY_FILE, 'utf8'))); } catch { policy = DEFAULT_SEAT_MARKS_POLICY; }
  cached = { at: now, policy };
  return policy;
}

export interface SeatMarkInput {
  /** The activity word of the row (working · idle · failed · stalled · …), as the list shows it. */
  readonly word: string;
  readonly seatState?: SeatState;
  readonly seatReason?: BlockReason;
  /** Who said so: `reported` = the pane's own eln, `derived` = the server's facts (an unreachable folder). */
  readonly seatSource?: 'reported' | 'derived';
  /** The block's detail code (plan-limit · seat-cap-limit · plan-blocked · cwd-unavailable …). */
  readonly seatDetail?: string;
  /** The rung that holds this seat's open ✋ on the ledger (absent = none or not read here). */
  readonly handRung?: string;
  /** Unread mail count of the seat's inbox (0 or absent = none). */
  readonly unread?: number;
}

export type BlockKind = 'person' | 'wait' | null;

/**
 * What a seat's state means: `person` = a person (대표 · OP) must act → ✋ · `wait` = another party answers it → ⏳ with `on`
 * (the seat · DSP · GUARDIAN) · null = neither. One reading for els and OP's board line (graphs/policies/seat-marks.yaml).
 */
export function blockKindOf(input: { seatState?: SeatState; seatReason?: BlockReason; seatSource?: 'reported' | 'derived'; seatDetail?: string; handRung?: string },
  policy: SeatMarksPolicy = readSeatMarksPolicy()): { kind: BlockKind; on?: string } {
  const rung = input.handRung?.trim().toUpperCase();
  if (input.seatState === 'WAITING_APPROVAL') return { kind: 'person' };
  if (input.seatState === 'WAITING_REPLY') return { kind: 'wait', ...(rung ? { on: rung } : {}) };
  if (input.seatState !== 'BLOCKED') return { kind: null };
  // The ladder already climbed to a person: ✋ whatever the code.
  if (rung && policy.personRungs.has(rung)) return { kind: 'person', on: rung };
  const owner = input.seatDetail ? policy.policyDetails.get(input.seatDetail) : undefined;
  if (owner) return { kind: 'wait', on: owner };
  const reason = input.seatReason;
  if (reason && policy.personReasons.has(reason)) return { kind: 'person', ...(rung ? { on: rung } : {}) };
  const waitOwner = reason ? policy.waitReasons.get(reason) : undefined;
  if (waitOwner) return { kind: 'wait', on: waitOwner === 'ledger' ? (rung ?? reason!) : waitOwner };
  // A BLOCKED with no code, or a code the table does not name: a person (the safe reading — never hide a stop).
  return { kind: 'person', ...(rung ? { on: rung } : {}) };
}

/** A person must act (✋). The old 3-argument call keeps working; detail and the ledger rung refine it. */
export function needsPerson(seatState: SeatState | undefined, seatReason: BlockReason | undefined, seatSource?: 'reported' | 'derived', seatDetail?: string, handRung?: string): boolean {
  return blockKindOf({ ...(seatState ? { seatState } : {}), ...(seatReason ? { seatReason } : {}), ...(seatSource ? { seatSource } : {}), ...(seatDetail ? { seatDetail } : {}), ...(handRung ? { handRung } : {}) }).kind === 'person';
}

/** Waiting on another party — a seat's answer, DSP, a timer — not a person (⏳). */
export function isWaiting(seatState: SeatState | undefined, seatReason: BlockReason | undefined, seatSource?: 'reported' | 'derived', seatDetail?: string, handRung?: string): boolean {
  return blockKindOf({ ...(seatState ? { seatState } : {}), ...(seatReason ? { seatReason } : {}), ...(seatSource ? { seatSource } : {}), ...(seatDetail ? { seatDetail } : {}), ...(handRung ? { handRung } : {}) }).kind === 'wait';
}

const ACTIVITY: Readonly<Record<string, string>> = { working: '🟢', idle: '⚪', failed: '🔴', stalled: '🟤', blocked: '🟡', done: '✅', unknown: '?' };

export function seatMarks(input: SeatMarkInput): { readonly activity: string; readonly attention: string; readonly needsPerson: boolean; readonly waitingOn?: string } {
  const block = blockKindOf(input);
  const person = block.kind === 'person';
  const unread = input.unread !== undefined && input.unread > 0 ? Math.floor(input.unread) : 0;
  const attention = person ? '✋' : unread > 0 ? `✉${unread}` : block.kind === 'wait' ? '⏳' : '';
  const activity = input.seatState === 'STALLED' ? ACTIVITY.stalled! : ACTIVITY[input.word] ?? '⚪';
  return { activity, attention, needsPerson: person, ...(block.kind === 'wait' && block.on ? { waitingOn: block.on } : {}) };
}
