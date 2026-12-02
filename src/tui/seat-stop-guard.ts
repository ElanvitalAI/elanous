/**
 * CTL-SENDER-SPOOF-SAME-UID mitigation guard for same-UID seat-stop control requests.
 *
 * Mitigations (all bounds loaded strictly from graphs/policies/ctl-sender-spoof-same-uid.yaml):
 * 1. Audit (requester pid, cwd, claimed sender, inferred seat, spoof flag) + one-line alert
 *    notification to target seat and OP on every accepted/guarded seat-stop.
 * 2. Per-seat per-minute rate limit window.
 * 3. Force mode requires OP/RES-INFRA allowlist AND explicit target-seat human-screen confirmation.
 * (Cryptographic authentication belongs to the DECISION-LEDGER-HUMAN-AUTH passkey series.)
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import type { SeatControlMode } from '../seat/seat-control.js';

export interface SeatStopGuardPolicy {
  readonly schemaVersion: number;
  readonly policyId: string;
  readonly rateLimitWindowMs: number;
  readonly maxStopsPerSeatPerMinute: number;
  readonly forceAllowedSenders: readonly string[];
  readonly requireForceHumanConfirmation: boolean;
  readonly notifyTargetSeat: boolean;
  readonly notifyOpSeat: boolean;
  readonly opSeatId: string;
  readonly auditSubdir: string;
  readonly auditLogFilename: string;
}

export interface SeatStopProvenance {
  readonly requesterPid: number | null;
  readonly requesterCwd: string | null;
}

export interface SeatStopAuditRecord {
  readonly requestId: string;
  readonly targetSeat: string;
  readonly mode: SeatControlMode;
  readonly claimedSender: string;
  readonly requesterPid: number | null;
  readonly requesterCwd: string | null;
  readonly inferredSeat: string | null;
  readonly spoofSuspected: boolean;
  readonly forceConfirmed: boolean | null;
  readonly outcome: string;
  readonly recordedAt: string;
}

export interface SeatStopNotice {
  readonly recipientSeat: string;
  readonly line: string;
  readonly audit: SeatStopAuditRecord;
}

export interface SeatForceConfirmRequest {
  readonly requestId: string;
  readonly targetSeat: string;
  readonly claimedSender: string;
  readonly requesterPid: number | null;
  readonly requesterCwd: string | null;
  readonly inferredSeat: string | null;
  readonly spoofSuspected: boolean;
}

export type SeatStopNotifier = (notice: SeatStopNotice) => void;
export type SeatStopAuditSink = (record: SeatStopAuditRecord) => void;

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_POLICY_PATH = resolve(
  THIS_DIR,
  '../../graphs/policies/ctl-sender-spoof-same-uid.yaml',
);

const rateWindowBySeat = new Map<string, number[]>();
let customNotifier: SeatStopNotifier | null = null;
let customAuditSink: SeatStopAuditSink | null = null;

function assertNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`SEAT_STOP_GUARD_POLICY_INVALID:${label}`);
  }
  return value.trim();
}

function assertPositiveSafeInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || Math.sign(value) !== 1) {
    throw new Error(`SEAT_STOP_GUARD_POLICY_INVALID:${label}`);
  }
  return value;
}

function assertBoolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') {
    throw new Error(`SEAT_STOP_GUARD_POLICY_INVALID:${label}`);
  }
  return value;
}

export function loadSeatStopGuardPolicy(
  policyPath: string = DEFAULT_POLICY_PATH,
): SeatStopGuardPolicy {
  if (!existsSync(policyPath)) {
    throw new Error(`SEAT_STOP_GUARD_POLICY_MISSING:${policyPath}`);
  }
  const parsed: unknown = parseYaml(readFileSync(policyPath, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('SEAT_STOP_GUARD_POLICY_INVALID:root');
  }
  const raw = parsed as Record<string, unknown>;
  if (
    !Array.isArray(raw.forceAllowedSenders)
    || raw.forceAllowedSenders.length === 0
    || !raw.forceAllowedSenders.every((s) => typeof s === 'string' && s.trim().length !== 0)
  ) {
    throw new Error('SEAT_STOP_GUARD_POLICY_INVALID:forceAllowedSenders');
  }
  return {
    schemaVersion: assertPositiveSafeInt(raw.schemaVersion, 'schemaVersion'),
    policyId: assertNonEmptyString(raw.policyId, 'policyId'),
    rateLimitWindowMs: assertPositiveSafeInt(raw.rateLimitWindowMs, 'rateLimitWindowMs'),
    maxStopsPerSeatPerMinute: assertPositiveSafeInt(raw.maxStopsPerSeatPerMinute, 'maxStopsPerSeatPerMinute'),
    forceAllowedSenders: Object.freeze(raw.forceAllowedSenders.map((s) => s.trim())),
    requireForceHumanConfirmation: assertBoolean(raw.requireForceHumanConfirmation, 'requireForceHumanConfirmation'),
    notifyTargetSeat: assertBoolean(raw.notifyTargetSeat, 'notifyTargetSeat'),
    notifyOpSeat: assertBoolean(raw.notifyOpSeat, 'notifyOpSeat'),
    opSeatId: assertNonEmptyString(raw.opSeatId, 'opSeatId'),
    auditSubdir: assertNonEmptyString(raw.auditSubdir, 'auditSubdir'),
    auditLogFilename: assertNonEmptyString(raw.auditLogFilename, 'auditLogFilename'),
  };
}

const SEAT_ID_RE = /^[A-Z][A-Z0-9_-]{0,63}$/;
const SEAT_IN_PATH_RE = /(?:^|[\\/])seats[\\/]([A-Za-z][A-Za-z0-9_-]{0,63})(?=[\\/]|$)/g;

export function inferSeatFromCwd(cwd: string | null): string | null {
  if (!cwd) return null;
  const match = [...cwd.matchAll(SEAT_IN_PATH_RE)].at(-1)?.[1];
  if (!match) return null;
  const normalized = match.trim().toUpperCase();
  return SEAT_ID_RE.test(normalized) ? normalized : null;
}

export function isSpoofSuspected(
  claimedSender: string,
  provenance: SeatStopProvenance,
  inferredSeat: string | null,
): boolean {
  if (provenance.requesterPid === null || provenance.requesterCwd === null) {
    return true;
  }
  if (inferredSeat !== null && inferredSeat !== claimedSender) {
    return true;
  }
  return false;
}

export function isForceSenderAllowed(
  claimedSender: string,
  policy: SeatStopGuardPolicy = loadSeatStopGuardPolicy(),
): boolean {
  return policy.forceAllowedSenders.includes(claimedSender);
}

export function checkSeatStopRateLimit(
  targetSeat: string,
  nowMs: number,
  policy: SeatStopGuardPolicy = loadSeatStopGuardPolicy(),
): { readonly allowed: boolean; readonly count: number; readonly cap: number } {
  const cutoff = nowMs - policy.rateLimitWindowMs;
  const active = (rateWindowBySeat.get(targetSeat) ?? []).filter((ts) => ts > cutoff);
  rateWindowBySeat.set(targetSeat, active);
  return {
    allowed: active.length < policy.maxStopsPerSeatPerMinute,
    count: active.length,
    cap: policy.maxStopsPerSeatPerMinute,
  };
}

export function recordSeatStopRateHit(
  targetSeat: string,
  nowMs: number,
  policy: SeatStopGuardPolicy = loadSeatStopGuardPolicy(),
): void {
  const cutoff = nowMs - policy.rateLimitWindowMs;
  const active = (rateWindowBySeat.get(targetSeat) ?? []).filter((ts) => ts > cutoff);
  active.push(nowMs);
  rateWindowBySeat.set(targetSeat, active);
}

function resolveAuditStateRoot(): string {
  const envDir = process.env.ELANOUS_STATE_DIR?.trim();
  if (envDir) return envDir;
  const xdg = process.env.XDG_DATA_HOME?.trim();
  return xdg ? join(xdg, 'elanous') : join(homedir(), '.local', 'share', 'elanous');
}

export function seatStopAuditLogPath(
  policy: SeatStopGuardPolicy = loadSeatStopGuardPolicy(),
  stateRoot: string = resolveAuditStateRoot(),
): string {
  return join(stateRoot, policy.auditSubdir, policy.auditLogFilename);
}

export function setSeatStopNotifier(next: SeatStopNotifier): () => void {
  customNotifier = next;
  return () => {
    if (customNotifier === next) customNotifier = null;
  };
}

export function setSeatStopAuditSink(next: SeatStopAuditSink): () => void {
  customAuditSink = next;
  return () => {
    if (customAuditSink === next) customAuditSink = null;
  };
}

export function formatSeatStopNoticeLine(audit: SeatStopAuditRecord): string {
  const pidLabel = audit.requesterPid === null ? 'unknown' : String(audit.requesterPid);
  const cwdLabel = audit.requesterCwd ?? 'unknown';
  const spoofLabel = audit.spoofSuspected ? 'suspected' : 'none';
  return `[seat-stop] target=${audit.targetSeat} mode=${audit.mode} sender=${audit.claimedSender} pid=${pidLabel} cwd=${cwdLabel} spoof=${spoofLabel} outcome=${audit.outcome}`;
}

export function recordSeatStopAuditAndNotify(
  input: Omit<SeatStopAuditRecord, 'recordedAt'> & { readonly nowMs?: number },
  policy: SeatStopGuardPolicy = loadSeatStopGuardPolicy(),
): { readonly audit: SeatStopAuditRecord; readonly notices: readonly SeatStopNotice[] } {
  const audit: SeatStopAuditRecord = {
    requestId: input.requestId,
    targetSeat: input.targetSeat,
    mode: input.mode,
    claimedSender: input.claimedSender,
    requesterPid: input.requesterPid,
    requesterCwd: input.requesterCwd,
    inferredSeat: input.inferredSeat,
    spoofSuspected: input.spoofSuspected,
    forceConfirmed: input.forceConfirmed,
    outcome: input.outcome,
    recordedAt: new Date(input.nowMs ?? Date.now()).toISOString(),
  };

  try {
    const logPath = seatStopAuditLogPath(policy);
    mkdirSync(dirname(logPath), { recursive: true });
    appendFileSync(logPath, `${JSON.stringify(audit)}\n`, 'utf8');
  } catch {
    /* durable write best effort if state root is read-only */
  }
  try {
    customAuditSink?.(audit);
  } catch {
    /* observability fail-open */
  }

  const line = formatSeatStopNoticeLine(audit);
  const recipients: string[] = [];
  if (policy.notifyTargetSeat) recipients.push(audit.targetSeat);
  if (policy.notifyOpSeat && !recipients.includes(policy.opSeatId)) {
    recipients.push(policy.opSeatId);
  }
  const notices: SeatStopNotice[] = recipients.map((recipientSeat) => ({
    recipientSeat,
    line,
    audit,
  }));

  for (const notice of notices) {
    try {
      customNotifier?.(notice);
    } catch {
      /* notifier fail-open */
    }
  }

  return { audit, notices };
}

export function readSeatStopAudits(
  policy: SeatStopGuardPolicy = loadSeatStopGuardPolicy(),
  stateRoot: string = resolveAuditStateRoot(),
): SeatStopAuditRecord[] {
  const logPath = seatStopAuditLogPath(policy, stateRoot);
  if (!existsSync(logPath)) return [];
  const raw = readFileSync(logPath, 'utf8');
  const out: SeatStopAuditRecord[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      out.push(JSON.parse(trimmed) as SeatStopAuditRecord);
    } catch {
      /* ignore malformed line */
    }
  }
  return out;
}

export function resetSeatStopGuardForTesting(): void {
  rateWindowBySeat.clear();
}
