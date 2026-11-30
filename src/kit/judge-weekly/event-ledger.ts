// JUDGE-LOAD-EFFECT-MEASURE (M7 · JUD #239555/#239557/#240138 · TC #240248) — durable judge-event ledger & validator.
//
// S: existing butler cases.jsonl (`loop-agent.case/1`) and judge-queue snapshots lack a shared requestId/roundId/eventId
//    join key across automatic and human judging lifecycles, so wait median & rounds could not be measured truthfully.
// C: guessing joins by PR number or treating missing/corrupt data as 0 hides judge-load regressions and breaks auditability.
// A: one append-only JSONL ledger (`<stateRoot>/judge-events/events.jsonl`) with an exclusive file lock enforcing atomic
//    eventId idempotency (conflict = rejected) and single-terminal uniqueness per (requestId, roundId).
//
// 세 얼굴: 관측 = `<stateRoot>/judge-events/events.jsonl` ⊕ `readJudgeEventsLedger` ·
//          판단 근거 = `validateJudgeEvent` ⊕ `foldJudgeEvents` (fail-closed on any conflict/missing request/duplicate terminal) ·
//          수복과 인계 = `appendJudgeEvent` takes an O_EXCL lock with stale-PID recovery and rejects conflicting writes without mutating disk.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { appendAuditLine } from '../audit-ledger/index.js';
import { eventMs } from '../kpi/index.js';

export interface JudgeWeeklyPolicy {
  readonly windowHours: number;
  readonly judgeWaitTargetMin: number;
  readonly holdCloseTargetHours: number;
  readonly lockStaleMs: number;
  readonly error: string | null;
}

export const judgeWeeklyPolicyPath = (): string => fileURLToPath(new URL('../../../graphs/policies/judge-weekly.yaml', import.meta.url));

const posNum = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);

/** Load `graphs/policies/judge-weekly.yaml`; unreadable or invalid YAML returns error (fail-closed for evaluation). */
export function loadJudgeWeeklyPolicy(path: string = judgeWeeklyPolicyPath()): JudgeWeeklyPolicy {
  const invalid = (error: string): JudgeWeeklyPolicy => ({ windowHours: 0, judgeWaitTargetMin: 0, holdCloseTargetHours: 0, lockStaleMs: 0, error });
  let parsed: unknown;
  try { parsed = parse(readFileSync(path, 'utf8')); }
  catch (e) { return invalid(`judge-weekly policy unreadable: ${String(e).slice(0, 120)}`); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return invalid('judge-weekly policy: not a mapping');
  const y = parsed as Record<string, unknown>;
  const windowHours = posNum(y.window_hours);
  const judgeWaitTargetMin = posNum(y.judge_wait_target_min);
  const holdCloseTargetHours = posNum(y.hold_close_target_hours);
  const lockStaleMs = posNum(y.lock_stale_ms);
  if (!windowHours || !judgeWaitTargetMin || !holdCloseTargetHours || !lockStaleMs) {
    return invalid('judge-weekly policy: window_hours, judge_wait_target_min, hold_close_target_hours, lock_stale_ms must be positive numbers');
  }
  return { windowHours, judgeWaitTargetMin, holdCloseTargetHours, lockStaleMs, error: null };
}

export const JUDGE_EVENT_SCHEMA = 'judge-event/1' as const;
export const JUDGE_EVENT_TYPES = ['request', 'attempt', 'terminal'] as const;
export type JudgeEventType = typeof JUDGE_EVENT_TYPES[number];
export const JUDGE_TERMINAL_STATES = ['completed', 'cancelled', 'failed'] as const;
export type JudgeTerminalState = typeof JUDGE_TERMINAL_STATES[number];
export const JUDGE_SCOPES = ['butler', 'human'] as const;
export type JudgeScope = typeof JUDGE_SCOPES[number];

export interface JudgeEvent {
  readonly schemaVersion: typeof JUDGE_EVENT_SCHEMA;
  readonly eventId: string;
  readonly eventType: JudgeEventType;
  readonly requestId: string;
  /** Required on attempt and terminal events; omitted on request events. */
  readonly roundId?: string;
  /** Required on attempt and terminal events; omitted on request events. */
  readonly attemptId?: string;
  readonly occurredAt: string;
  readonly producer: string;
  readonly cellId: string;
  readonly scope?: JudgeScope;
  readonly pr?: number;
  readonly head?: string;
  readonly verdict?: string;
  /** Required on terminal events; omitted on request/attempt events. */
  readonly terminalState?: JudgeTerminalState;
  readonly evidenceRefs?: readonly string[];
}

export interface FoldedJudgeRound {
  readonly requestId: string;
  readonly roundId: string;
  readonly startedAtMs: number;
  readonly terminal: JudgeEvent | null;
  readonly terminalAtMs: number | null;
  readonly attempts: readonly JudgeEvent[];
}

export interface FoldedJudgeRequest {
  readonly request: JudgeEvent;
  readonly requestedAtMs: number;
  readonly rounds: ReadonlyMap<string, FoldedJudgeRound>;
  readonly lastTerminalAtMs: number | null;
  readonly isPending: boolean;
}

export type JudgeEventsFoldResult =
  | { readonly status: 'ok'; readonly events: readonly JudgeEvent[]; readonly requests: ReadonlyMap<string, FoldedJudgeRequest> }
  | { readonly status: 'invalid'; readonly reason: string };

export type JudgeEventsReadResult =
  | { readonly status: 'ok'; readonly rows: readonly unknown[] }
  | { readonly status: 'missing' }
  | { readonly status: 'error'; readonly reason: string };

export const judgeEventsPath = (stateRoot: string): string => join(stateRoot, 'judge-events', 'events.jsonl');

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

const ALLOWED_KEYS = new Set([
  'schemaVersion', 'eventId', 'eventType', 'requestId', 'roundId', 'attemptId',
  'occurredAt', 'producer', 'cellId', 'scope', 'pr', 'head', 'verdict', 'terminalState', 'evidenceRefs',
]);

/** Canonical JSON representation for idempotent retransmission comparison. */
function canonicalEvent(e: JudgeEvent): string {
  return JSON.stringify({
    schemaVersion: e.schemaVersion,
    eventId: e.eventId,
    eventType: e.eventType,
    requestId: e.requestId,
    ...(e.roundId !== undefined ? { roundId: e.roundId } : {}),
    ...(e.attemptId !== undefined ? { attemptId: e.attemptId } : {}),
    occurredAt: e.occurredAt,
    producer: e.producer,
    cellId: e.cellId,
    ...(e.scope !== undefined ? { scope: e.scope } : {}),
    ...(e.pr !== undefined ? { pr: e.pr } : {}),
    ...(e.head !== undefined ? { head: e.head } : {}),
    ...(e.verdict !== undefined ? { verdict: e.verdict } : {}),
    ...(e.terminalState !== undefined ? { terminalState: e.terminalState } : {}),
    ...(e.evidenceRefs !== undefined ? { evidenceRefs: e.evidenceRefs } : {}),
  });
}

/** Pure: validate one raw row against the `judge-event/1` contract (#239555/#239557). */
export function validateJudgeEvent(raw: unknown): { readonly ok: true; readonly event: JudgeEvent } | { readonly ok: false; readonly reason: string } {
  if (!isRecord(raw)) return { ok: false, reason: 'event is not an object' };
  for (const key of Object.keys(raw)) if (!ALLOWED_KEYS.has(key)) return { ok: false, reason: `unexpected field: ${key}` };
  if (raw.schemaVersion !== JUDGE_EVENT_SCHEMA) return { ok: false, reason: `unsupported schemaVersion: ${String(raw.schemaVersion)}` };
  if (!nonEmpty(raw.eventId)) return { ok: false, reason: 'missing eventId' };
  if (typeof raw.eventType !== 'string' || !(JUDGE_EVENT_TYPES as readonly string[]).includes(raw.eventType)) {
    return { ok: false, reason: `invalid eventType: ${String(raw.eventType)}` };
  }
  const eventType = raw.eventType as JudgeEventType;
  if (!nonEmpty(raw.requestId)) return { ok: false, reason: 'missing requestId' };
  if (typeof raw.occurredAt !== 'string' || eventMs(raw.occurredAt) === null) return { ok: false, reason: 'invalid occurredAt' };
  if (!nonEmpty(raw.producer)) return { ok: false, reason: 'missing producer' };
  if (!nonEmpty(raw.cellId)) return { ok: false, reason: 'missing cellId' };

  if (eventType === 'request') {
    if (raw.roundId !== undefined || raw.attemptId !== undefined) return { ok: false, reason: 'request event must not carry roundId/attemptId' };
    if (raw.terminalState !== undefined) return { ok: false, reason: 'request event must not carry terminalState' };
  } else {
    if (!nonEmpty(raw.roundId)) return { ok: false, reason: `${eventType} event missing roundId` };
    if (!nonEmpty(raw.attemptId)) return { ok: false, reason: `${eventType} event missing attemptId` };
    if (eventType === 'terminal') {
      if (typeof raw.terminalState !== 'string' || !(JUDGE_TERMINAL_STATES as readonly string[]).includes(raw.terminalState)) {
        return { ok: false, reason: `terminal event invalid terminalState: ${String(raw.terminalState)}` };
      }
    } else if (raw.terminalState !== undefined) {
      return { ok: false, reason: 'attempt event must not carry terminalState' };
    }
  }

  if (raw.scope !== undefined && (typeof raw.scope !== 'string' || !(JUDGE_SCOPES as readonly string[]).includes(raw.scope))) {
    return { ok: false, reason: `invalid scope: ${String(raw.scope)}` };
  }
  if (raw.pr !== undefined && (!Number.isInteger(raw.pr) || (raw.pr as number) <= 0)) {
    return { ok: false, reason: `invalid pr: ${String(raw.pr)}` };
  }
  if (raw.head !== undefined && !nonEmpty(raw.head)) return { ok: false, reason: 'invalid head' };
  if (raw.verdict !== undefined && !nonEmpty(raw.verdict)) return { ok: false, reason: 'invalid verdict' };
  if (raw.evidenceRefs !== undefined) {
    if (!Array.isArray(raw.evidenceRefs) || !raw.evidenceRefs.every(nonEmpty)) {
      return { ok: false, reason: 'invalid evidenceRefs' };
    }
  }

  const event: JudgeEvent = {
    schemaVersion: JUDGE_EVENT_SCHEMA,
    eventId: raw.eventId,
    eventType,
    requestId: raw.requestId,
    ...(raw.roundId !== undefined ? { roundId: raw.roundId as string } : {}),
    ...(raw.attemptId !== undefined ? { attemptId: raw.attemptId as string } : {}),
    occurredAt: raw.occurredAt,
    producer: raw.producer,
    cellId: raw.cellId,
    ...(raw.scope !== undefined ? { scope: raw.scope as JudgeScope } : {}),
    ...(raw.pr !== undefined ? { pr: raw.pr as number } : {}),
    ...(raw.head !== undefined ? { head: raw.head as string } : {}),
    ...(raw.verdict !== undefined ? { verdict: raw.verdict as string } : {}),
    ...(raw.terminalState !== undefined ? { terminalState: raw.terminalState as JudgeTerminalState } : {}),
    ...(raw.evidenceRefs !== undefined ? { evidenceRefs: [...(raw.evidenceRefs as string[])] } : {}),
  };
  return { ok: true, event };
}

/**
 * Pure: fold raw judge-event rows with fail-closed validation.
 * - Retransmission with identical eventId + canonical payload is deduplicated.
 * - Conflicting payload for the same eventId → invalid.
 * - Multiple request events per requestId, missing request, attempt/terminal before request,
 *   reused (requestId, roundId, attemptId), multiple terminals per (requestId, roundId),
 *   or attempt after round terminal → invalid.
 */
export function foldJudgeEvents(rawRows: readonly unknown[]): JudgeEventsFoldResult {
  const byId = new Map<string, { event: JudgeEvent; canon: string }>();
  for (let i = 0; i < rawRows.length; i++) {
    const validated = validateJudgeEvent(rawRows[i]);
    if (!validated.ok) return { status: 'invalid', reason: `row ${i}: ${validated.reason}` };
    const canon = canonicalEvent(validated.event);
    const existing = byId.get(validated.event.eventId);
    if (existing) {
      if (existing.canon !== canon) return { status: 'invalid', reason: `eventId conflict: ${validated.event.eventId}` };
      continue;
    }
    byId.set(validated.event.eventId, { event: validated.event, canon });
  }

  const events = [...byId.values()].map(v => v.event);
  const requestMap = new Map<string, { event: JudgeEvent; atMs: number }>();
  for (const e of events) {
    if (e.eventType !== 'request') continue;
    if (requestMap.has(e.requestId)) return { status: 'invalid', reason: `multiple request events: ${e.requestId}` };
    requestMap.set(e.requestId, { event: e, atMs: eventMs(e.occurredAt)! });
  }

  type MutableRound = { requestId: string; roundId: string; startedAtMs: number; terminal: JudgeEvent | null; terminalAtMs: number | null; attempts: JudgeEvent[]; attemptTimes: number[] };
  const roundsByReq = new Map<string, Map<string, MutableRound>>();
  const attemptKeys = new Set<string>();

  for (const e of events) {
    if (e.eventType === 'request') continue;
    const req = requestMap.get(e.requestId);
    const atMs = eventMs(e.occurredAt)!;
    if (!req) return { status: 'invalid', reason: `missing request for ${e.requestId}` };
    if (atMs < req.atMs) return { status: 'invalid', reason: `${e.eventType} before request for ${e.requestId}` };
    const attemptKey = JSON.stringify([e.requestId, e.roundId, e.attemptId]);
    if (attemptKeys.has(attemptKey)) return { status: 'invalid', reason: `attemptId reused: ${e.requestId}/${e.roundId}/${e.attemptId}` };
    attemptKeys.add(attemptKey);

    let reqRounds = roundsByReq.get(e.requestId);
    if (!reqRounds) { reqRounds = new Map(); roundsByReq.set(e.requestId, reqRounds); }
    let round = reqRounds.get(e.roundId!);
    if (!round) {
      round = { requestId: e.requestId, roundId: e.roundId!, startedAtMs: atMs, terminal: null, terminalAtMs: null, attempts: [], attemptTimes: [] };
      reqRounds.set(e.roundId!, round);
    } else if (atMs < round.startedAtMs) {
      round.startedAtMs = atMs;
    }

    if (e.eventType === 'terminal') {
      if (round.terminal !== null) return { status: 'invalid', reason: `multiple round terminals: ${e.requestId}/${e.roundId}` };
      round.terminal = e;
      round.terminalAtMs = atMs;
    } else {
      round.attempts.push(e);
      round.attemptTimes.push(atMs);
    }
  }

  const requests = new Map<string, FoldedJudgeRequest>();
  for (const [requestId, req] of requestMap) {
    const reqRounds = roundsByReq.get(requestId) ?? new Map<string, MutableRound>();
    const foldedRounds = new Map<string, FoldedJudgeRound>();
    let lastTerminalAtMs: number | null = null;
    let openRound = false;
    for (const [roundId, r] of reqRounds) {
      if (r.terminalAtMs !== null && r.attemptTimes.some(t => t > r.terminalAtMs!)) {
        return { status: 'invalid', reason: `attempt after terminal: ${requestId}/${roundId}` };
      }
      if (r.terminalAtMs === null) openRound = true;
      else if (lastTerminalAtMs === null || r.terminalAtMs > lastTerminalAtMs) lastTerminalAtMs = r.terminalAtMs;
      foldedRounds.set(roundId, {
        requestId: r.requestId,
        roundId: r.roundId,
        startedAtMs: r.startedAtMs,
        terminal: r.terminal,
        terminalAtMs: r.terminalAtMs,
        attempts: r.attempts,
      });
    }
    const isPending = foldedRounds.size === 0 || openRound;
    requests.set(requestId, {
      request: req.event,
      requestedAtMs: req.atMs,
      rounds: foldedRounds,
      lastTerminalAtMs: isPending ? null : lastTerminalAtMs,
      isPending,
    });
  }

  return { status: 'ok', events, requests };
}

/** Read and parse the judge-events JSONL ledger; distinguishes missing from corrupt/unreadable. */
export function readJudgeEventsLedger(
  stateRoot: string,
  io: { readonly exists?: (path: string) => boolean; readonly readFile?: (path: string) => string } = {},
): JudgeEventsReadResult {
  const path = judgeEventsPath(stateRoot);
  const exists = io.exists ?? existsSync;
  const readFile = io.readFile ?? ((p: string) => readFileSync(p, 'utf8'));
  let present: boolean;
  try { present = exists(path); } catch (e) { return { status: 'error', reason: `exists check failed: ${e instanceof Error ? e.message : String(e)}` }; }
  if (!present) return { status: 'missing' };
  let text: string;
  try { text = readFile(path); } catch (e) { return { status: 'error', reason: `read failed: ${e instanceof Error ? e.message : String(e)}` }; }
  const rows: unknown[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (!trimmed) continue;
    try { rows.push(JSON.parse(trimmed)); }
    catch (e) { return { status: 'error', reason: `invalid JSON at line ${i + 1}: ${e instanceof Error ? e.message : String(e)}` }; }
  }
  return { status: 'ok', rows };
}

const isPidAlive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
};

function acquireLedgerLock(lockPath: string, now: Date, staleMs: number, pid = process.pid, isAlive = isPidAlive): { readonly ok: true; release(): void } | { readonly ok: false; readonly reason: string } {
  mkdirSync(dirname(lockPath), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lockPath, 'wx', 0o600);
      try { writeSync(fd, JSON.stringify({ pid, at: now.toISOString() })); } finally { closeSync(fd); }
      return {
        ok: true,
        release: () => {
          try {
            const cur = JSON.parse(readFileSync(lockPath, 'utf8')) as { pid?: number };
            if (cur.pid === pid) rmSync(lockPath, { force: true });
          } catch { /* gone */ }
        },
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return { ok: false, reason: `lock error: ${e instanceof Error ? e.message : String(e)}` };
      let cur: { pid?: number; at?: string } = {};
      try { cur = JSON.parse(readFileSync(lockPath, 'utf8')) as typeof cur; } catch { /* torn lock = stale */ }
      const age = now.getTime() - Date.parse(cur.at ?? '');
      const stale = !Number.isFinite(age) || age > staleMs || !cur.pid || !isAlive(cur.pid);
      if (!stale) return { ok: false, reason: `ledger locked by pid ${cur.pid}` };
      rmSync(lockPath, { force: true });
    }
  }
  return { ok: false, reason: 'ledger lock contention' };
}

export type AppendJudgeEventResult =
  | { readonly status: 'appended' }
  | { readonly status: 'duplicate' }
  | { readonly status: 'rejected'; readonly reason: string };

/**
 * Durable atomic append to `<stateRoot>/judge-events/events.jsonl`.
 * Enforces cross-process terminal uniqueness and eventId idempotency under an O_EXCL lock.
 */
export function appendJudgeEvent(
  stateRoot: string,
  event: JudgeEvent,
  opts: { readonly now?: Date; readonly pid?: number; readonly isAlive?: (pid: number) => boolean; readonly policyPath?: string } = {},
): AppendJudgeEventResult {
  const checked = validateJudgeEvent(event);
  if (!checked.ok) return { status: 'rejected', reason: checked.reason };
  const policy = loadJudgeWeeklyPolicy(opts.policyPath);
  if (policy.error) return { status: 'rejected', reason: policy.error };
  const path = judgeEventsPath(stateRoot);
  const lock = acquireLedgerLock(join(dirname(path), 'events.lock'), opts.now ?? new Date(), policy.lockStaleMs, opts.pid, opts.isAlive);
  if (!lock.ok) return { status: 'rejected', reason: lock.reason };
  try {
    const read = readJudgeEventsLedger(stateRoot);
    if (read.status === 'error') return { status: 'rejected', reason: `existing ledger unreadable: ${read.reason}` };
    const existingRows = read.status === 'ok' ? read.rows : [];
    const existingFold = foldJudgeEvents(existingRows);
    if (existingFold.status === 'invalid') return { status: 'rejected', reason: `existing ledger invalid: ${existingFold.reason}` };
    const candidateCanon = canonicalEvent(checked.event);
    const sameId = existingFold.events.find(e => e.eventId === checked.event.eventId);
    if (sameId) {
      return canonicalEvent(sameId) === candidateCanon
        ? { status: 'duplicate' }
        : { status: 'rejected', reason: `eventId conflict: ${checked.event.eventId}` };
    }
    const nextFold = foldJudgeEvents([...existingRows, checked.event]);
    if (nextFold.status === 'invalid') return { status: 'rejected', reason: nextFold.reason };
    appendAuditLine(path, candidateCanon, { maxBytes: 0 });
    return { status: 'appended' };
  } finally {
    lock.release();
  }
}
