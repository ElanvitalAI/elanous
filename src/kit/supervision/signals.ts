import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { debug } from '../../debug/log.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import type { SupervisorLoopRef } from '../../supervision/incident-claim.js';

/**
 * Unified supervisor signal vocabulary (`sig/v1`, SUPERVISOR-SIGNALS-AND-ACTORS-1118 §2).
 * Covers all 18 rows of §2 (expanding the 2 slash-paired rows `host.overloaded`/`host.lost`
 * and `seat.silent`/`mail.silent` into explicit canonical signal names).
 */
export const SUPERVISOR_SIGNAL_TYPES = [
  'run.failed',
  'run.stalled',
  'run.looping',
  'gate.failed',
  'release.incident',
  'release.stalled',
  'land.refused',
  'review.capped',
  'scope.escaped',
  'residue.found',
  'host.overloaded',
  'host.lost',
  'disk.low',
  'cred.expiring',
  'cost.over',
  'loop.tick.failed',
  'seat.silent',
  'mail.silent',
  'supervisor.silent',
  'supervisor.edit.refused',
] as const;

export type SupervisorSignalType = (typeof SUPERVISOR_SIGNAL_TYPES)[number];
export type SupervisorSignalSeverity = 'info' | 'warn' | 'red';

export interface SupervisorSignalSubject {
  readonly kind: string;
  readonly id: string;
}

export interface SupervisorSignalRecord {
  readonly schema: 'sig/v1';
  readonly type: SupervisorSignalType;
  readonly subject: SupervisorSignalSubject;
  readonly severity: SupervisorSignalSeverity;
  readonly evidenceRef: string;
  readonly firstSeen: string;
  readonly lastSeen: string;
  readonly count: number;
  readonly dedupeKey: string;
  readonly source: SupervisorLoopRef;
  readonly signature: string;
  readonly summary?: string;
}

export interface EmitSignalInput {
  readonly type: SupervisorSignalType;
  readonly subject: SupervisorSignalSubject;
  readonly severity: SupervisorSignalSeverity;
  readonly evidenceRef: string;
  readonly source: SupervisorLoopRef;
  readonly signature?: string;
  readonly summary?: string;
  readonly at?: string;
}

export interface EmitSignalOptions {
  readonly stateRoot?: string;
  readonly foldWindowMs?: number;
}

export interface EmitSignalResult {
  readonly signal: SupervisorSignalRecord;
  readonly folded: boolean;
  readonly ledgerPath: string;
}

const MS_PER_HOUR = 60 * 60 * 1_000;
const SIGNAL_TYPE_SET: ReadonlySet<string> = new Set(SUPERVISOR_SIGNAL_TYPES);
const VALID_LOOP_REF_RE = /^loop:[a-z][a-z0-9-]*@[1-9]\d*$/u;

const LEGACY_SIGNAL_MAP: Readonly<Record<string, SupervisorSignalType>> = {
  'harness-run': 'run.failed',
  'release-run': 'run.failed',
  'recordRunExit': 'run.failed',
  'stop_class': 'run.failed',
  'stall-watch': 'run.stalled',
  'run-supervisor-wait-streak': 'run.stalled',
  'no-pr-streak-stop': 'run.stalled',
  'oscillation-seen': 'run.looping',
  'review-repeat': 'run.looping',
  'review-loop-breaker': 'run.looping',
  'gate.verdict': 'gate.failed',
  'gate-shard-failed': 'gate.failed',
  'release.incident.host-lost': 'host.lost',
  'release-stall-watch': 'release.stalled',
  'land-preflight': 'land.refused',
  'r5-cap': 'review.capped',
  'review-budget-exhausted': 'review.capped',
  'scope-escape': 'scope.escaped',
  'mustfix-scope': 'scope.escaped',
  'harness-gc': 'residue.found',
  'pod-vanished': 'host.lost',
  'disk-steward': 'disk.low',
  'guardian.credential-expiry': 'cred.expiring',
  'budget-guard': 'cost.over',
  'loop-tick': 'loop.tick.failed',
  'op-silence-watch-a120': 'mail.silent',
  'seat-liveness': 'seat.silent',
  'silence-watch': 'supervisor.silent',
  'tick-peer-edit-refused': 'supervisor.edit.refused',
};

export function isSupervisorSignalType(value: string): value is SupervisorSignalType {
  return SIGNAL_TYPE_SET.has(value);
}

/** Map legacy signal / failure names into canonical `sig/v1` vocabulary. */
export function mapLegacySignalName(
  legacyName: string,
  failureSource?: 'release-run' | 'harness-run' | 'loop-tick' | 'cron',
): SupervisorSignalType {
  const trimmed = legacyName.trim();
  if (isSupervisorSignalType(trimmed)) return trimmed;
  const direct = LEGACY_SIGNAL_MAP[trimmed];
  if (direct) return direct;
  if (trimmed.startsWith('release.incident')) return 'release.incident';
  if (failureSource === 'loop-tick') return 'loop.tick.failed';
  if (failureSource === 'release-run' || failureSource === 'harness-run' || failureSource === 'cron') {
    return 'run.failed';
  }
  return 'run.failed';
}

export function buildSignalDedupeKey(
  type: SupervisorSignalType,
  subjectId: string,
  signature = 'default',
): string {
  const cleanSig = signature.trim() || 'default';
  return `${type}:${subjectId.trim()}:${cleanSig}`;
}

export function signalLedgerDate(isoTimestamp: string): string {
  const ms = Date.parse(isoTimestamp);
  if (!Number.isFinite(ms)) throw new Error(`invalid signal timestamp: ${isoTimestamp}`);
  return new Date(ms).toISOString().slice(0, 10);
}

export function signalLedgerPath(stateRoot: string, isoTimestamp: string): string {
  return join(stateRoot, 'supervision', 'signals', `${signalLedgerDate(isoTimestamp)}.jsonl`);
}

function severityToLogLevel(severity: SupervisorSignalSeverity): 'error' | 'warn' | 'info' {
  if (severity === 'red') return 'error';
  if (severity === 'warn') return 'warn';
  return 'info';
}

function readLedgerFile(file: string): SupervisorSignalRecord[] {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const records: SupervisorSignalRecord[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    records.push(JSON.parse(line) as SupervisorSignalRecord);
  }
  return records;
}

function writeLedgerAtomic(file: string, records: readonly SupervisorSignalRecord[]): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    const body = records.map((row) => JSON.stringify(row)).join('\n');
    writeFileSync(tmp, body ? `${body}\n` : '', 'utf8');
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

/**
 * Emit a canonical `sig/v1` supervisor signal:
 * - folds matching `dedupeKey` within `foldWindowMs` (default 1 hour) by incrementing `count` and advancing `lastSeen`,
 * - persists to `<stateRoot>/supervision/signals/<YYYY-MM-DD>.jsonl`,
 * - logs under `signal.<type>` in `elanous logs`.
 */
export function emitSignal(input: EmitSignalInput, opts: EmitSignalOptions = {}): EmitSignalResult {
  if (!isSupervisorSignalType(input.type)) {
    throw new Error(`unknown supervisor signal type: ${String(input.type)}`);
  }
  if (!input.subject?.kind?.trim() || !input.subject?.id?.trim()) {
    throw new Error('supervisor signal requires subject.kind and subject.id');
  }
  if (!VALID_LOOP_REF_RE.test(input.source)) {
    throw new Error(`supervisor signal requires valid loop ref source, got: ${String(input.source)}`);
  }
  if (!input.evidenceRef.trim()) {
    throw new Error('supervisor signal requires non-empty evidenceRef');
  }

  const at = input.at ?? new Date().toISOString();
  const atMs = Date.parse(at);
  if (!Number.isFinite(atMs)) throw new Error(`invalid signal timestamp: ${at}`);

  const signature = input.signature?.trim() || 'default';
  const dedupeKey = buildSignalDedupeKey(input.type, input.subject.id, signature);
  const stateRoot = opts.stateRoot ?? effectiveInstanceRoot();
  const foldWindowMs = opts.foldWindowMs ?? MS_PER_HOUR;
  const ledgerPath = signalLedgerPath(stateRoot, at);

  const records = readLedgerFile(ledgerPath);
  let folded = false;
  let resultRecord: SupervisorSignalRecord | undefined;

  for (let i = records.length - 1; i >= 0; i--) {
    const existing = records[i]!;
    if (existing.dedupeKey !== dedupeKey) continue;
    const prevMs = Date.parse(existing.lastSeen);
    if (atMs - prevMs >= 0 && atMs - prevMs < foldWindowMs) {
      resultRecord = {
        ...existing,
        severity: input.severity,
        evidenceRef: input.evidenceRef,
        lastSeen: at,
        count: existing.count + 1,
        ...(input.summary ? { summary: input.summary } : {}),
      };
      records[i] = resultRecord;
      folded = true;
      break;
    }
  }

  if (!resultRecord) {
    resultRecord = {
      schema: 'sig/v1',
      type: input.type,
      subject: { kind: input.subject.kind.trim(), id: input.subject.id.trim() },
      severity: input.severity,
      evidenceRef: input.evidenceRef.trim(),
      firstSeen: at,
      lastSeen: at,
      count: 1,
      dedupeKey,
      source: input.source,
      signature,
      ...(input.summary ? { summary: input.summary } : {}),
    };
    records.push(resultRecord);
  }

  writeLedgerAtomic(ledgerPath, records);
  debug.log(`signal.${resultRecord.type}`, folded ? 'folded' : 'emitted', resultRecord, {
    level: severityToLogLevel(resultRecord.severity),
  });

  return { signal: resultRecord, folded, ledgerPath };
}

export function readSignals(opts: {
  readonly stateRoot?: string;
  readonly date?: string;
  readonly type?: SupervisorSignalType;
  readonly dedupeKey?: string;
} = {}): SupervisorSignalRecord[] {
  const stateRoot = opts.stateRoot ?? effectiveInstanceRoot();
  const date = opts.date ?? new Date().toISOString().slice(0, 10);
  const file = join(stateRoot, 'supervision', 'signals', `${date}.jsonl`);
  return readLedgerFile(file).filter((record) => {
    if (opts.type && record.type !== opts.type) return false;
    if (opts.dedupeKey && record.dedupeKey !== opts.dedupeKey) return false;
    return true;
  });
}

/** Adapter converting legacy `heal-intake` `FailureEvent` records into canonical `sig/v1` signal inputs. */
export function failureEventToSignalInput(event: {
  readonly source: 'release-run' | 'harness-run' | 'loop-tick' | 'cron';
  readonly kind: string;
  readonly ref: string;
  readonly summary: string;
  readonly at: string;
}): EmitSignalInput {
  const type = mapLegacySignalName(event.kind, event.source);
  const subjectKind =
    event.source === 'release-run'
      ? 'release'
      : event.source === 'loop-tick'
        ? 'loop'
        : 'run';
  return {
    type,
    subject: { kind: subjectKind, id: event.ref },
    severity: 'red',
    evidenceRef: `heal-inbox:${event.source}:${event.ref}`,
    source: 'loop:heal-loop@1',
    signature: event.kind,
    summary: event.summary,
    at: event.at,
  };
}
