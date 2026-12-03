import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { acquireLockAsync } from '../../storage/file-lock.js';
import type { SupervisorLoopRef } from '../../supervision/incident-claim.js';

/** Six inter-supervisor request kinds (`req/v1`, SUPERVISOR-SIGNALS-AND-ACTORS-1118 §3). */
export const SUPERVISOR_REQUEST_KINDS = [
  'claim',
  'handoff',
  'ask-diagnose',
  'ask-repair',
  'escalate',
  'release',
] as const;

export type SupervisorRequestKind = (typeof SUPERVISOR_REQUEST_KINDS)[number];
export type SupervisorRequestState = 'open' | 'accepted' | 'refused' | 'expired' | 'done';
export type SupervisorRequestTarget = SupervisorLoopRef | `seat:${string}` | 'ceo';

export interface SupervisorRequestSubject {
  readonly kind: string;
  readonly id: string;
}

export interface SupervisorRequestRecord {
  readonly schema: 'req/v1';
  readonly reqId: string;
  readonly kind: SupervisorRequestKind;
  readonly from: SupervisorLoopRef;
  readonly to: SupervisorRequestTarget;
  readonly subject: SupervisorRequestSubject;
  readonly signalRef: string;
  readonly body: string;
  readonly evidenceRefs: readonly string[];
  readonly createdAt: string;
  readonly deadline: string;
  readonly claimToken?: string;
  readonly inReplyTo?: string;
  readonly state: SupervisorRequestState;
  readonly responseReason?: string;
  readonly receiptRef?: string;
  readonly updatedAt: string;
}

export interface CreateSupervisorRequestInput {
  readonly reqId?: string;
  readonly kind: SupervisorRequestKind;
  readonly from: SupervisorLoopRef;
  readonly to: SupervisorRequestTarget;
  readonly subject: SupervisorRequestSubject;
  readonly signalRef: string;
  readonly body: string;
  readonly evidenceRefs?: readonly string[];
  readonly claimToken?: string;
  readonly inReplyTo?: string;
  readonly now?: Date;
  readonly ttlMs?: number;
}

export interface OpMailExitPayload {
  readonly to: 'OP';
  readonly kind: 'req';
  readonly originKey: string;
  readonly subject: string;
  readonly body: string;
  readonly evidenceRefs: readonly string[];
}

export interface CeoDecisionExitPayload {
  readonly category: 'other';
  readonly ref: string;
  readonly title: string;
  readonly body: string;
  readonly dueAt: string;
  readonly evidenceRefs: readonly string[];
}

const VALID_LOOP_REF_RE = /^loop:[a-z][a-z0-9-]*@[1-9]\d*$/u;
const VALID_SEAT_REF_RE = /^seat:[A-Z0-9][A-Z0-9_-]*$/u;
const VALID_REQ_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const MS_PER_MINUTE = 60_000;

export function defaultRequestTtlMs(kind: SupervisorRequestKind): number {
  switch (kind) {
    case 'ask-diagnose':
      return 10 * MS_PER_MINUTE; // 출처: SUPERVISOR-SIGNALS-AND-ACTORS-1118 §3 (10분)
    case 'ask-repair':
    case 'claim':
      return 30 * MS_PER_MINUTE; // 출처: SUPERVISOR-SIGNALS-AND-ACTORS-1118 §3 (30분)
    case 'handoff':
      return 5 * MS_PER_MINUTE; // 출처: SUPERVISOR-SIGNALS-AND-ACTORS-1118 §3 (5분)
    case 'escalate':
    case 'release':
      return 15 * MS_PER_MINUTE; // 출처: SUPERVISOR-SIGNALS-AND-ACTORS-1118 §3 (15분)
  }
}

export function isValidRequestTarget(target: string): target is SupervisorRequestTarget {
  return target === 'ceo' || VALID_LOOP_REF_RE.test(target) || VALID_SEAT_REF_RE.test(target);
}

export function supervisorRequestsDir(stateRoot = effectiveInstanceRoot()): string {
  return join(stateRoot, 'supervision', 'requests');
}

export function supervisorRequestPath(reqId: string, stateRoot = effectiveInstanceRoot()): string {
  if (!VALID_REQ_ID_RE.test(reqId)) throw new Error(`invalid supervisor request id: ${reqId}`);
  return join(supervisorRequestsDir(stateRoot), `${reqId}.json`);
}

function readRequestFile(file: string): SupervisorRequestRecord | null {
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8')) as SupervisorRequestRecord;
}

function writeRequestAtomic(file: string, record: SupervisorRequestRecord): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

async function withRequestLock<T>(file: string, work: () => T | Promise<T>): Promise<T> {
  mkdirSync(dirname(file), { recursive: true });
  const lock = await acquireLockAsync(`${file}.lock`);
  try {
    return await work();
  } finally {
    lock.release();
  }
}

export async function createSupervisorRequest(
  input: CreateSupervisorRequestInput,
  stateRoot = effectiveInstanceRoot(),
): Promise<SupervisorRequestRecord> {
  if (!VALID_LOOP_REF_RE.test(input.from)) {
    throw new Error(`invalid supervisor request sender: ${input.from}`);
  }
  if (!isValidRequestTarget(input.to)) {
    throw new Error(`invalid supervisor request target: ${input.to}`);
  }
  if (!input.subject?.kind?.trim() || !input.subject?.id?.trim()) {
    throw new Error('supervisor request requires subject.kind and subject.id');
  }
  if (!input.signalRef.trim()) {
    throw new Error('supervisor request requires non-empty signalRef');
  }
  if (input.kind === 'ask-repair' && (!input.evidenceRefs || input.evidenceRefs.length === 0)) {
    throw new Error('ask-repair request requires at least one evidenceRef');
  }

  const now = input.now ?? new Date();
  const ttlMs = input.ttlMs ?? defaultRequestTtlMs(input.kind);
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) {
    throw new Error('supervisor request ttlMs must be a positive safe integer');
  }
  const reqId = input.reqId?.trim() || `req-${randomUUID()}`;
  const file = supervisorRequestPath(reqId, stateRoot);

  return withRequestLock(file, () => {
    if (existsSync(file)) throw new Error(`supervisor request already exists: ${reqId}`);
    const createdAt = now.toISOString();
    const record: SupervisorRequestRecord = {
      schema: 'req/v1',
      reqId,
      kind: input.kind,
      from: input.from,
      to: input.to,
      subject: { kind: input.subject.kind.trim(), id: input.subject.id.trim() },
      signalRef: input.signalRef.trim(),
      body: input.body,
      evidenceRefs: [...(input.evidenceRefs ?? [])],
      createdAt,
      deadline: new Date(now.getTime() + ttlMs).toISOString(),
      ...(input.claimToken ? { claimToken: input.claimToken } : {}),
      ...(input.inReplyTo ? { inReplyTo: input.inReplyTo } : {}),
      state: 'open',
      updatedAt: createdAt,
    };
    writeRequestAtomic(file, record);
    return record;
  });
}

export async function respondSupervisorRequest(
  reqId: string,
  response: {
    readonly decision: 'accepted' | 'refused';
    readonly reason?: string;
    readonly now?: Date;
  },
  stateRoot = effectiveInstanceRoot(),
): Promise<SupervisorRequestRecord> {
  if (response.decision === 'refused' && !response.reason?.trim()) {
    throw new Error('refusing a supervisor request requires a non-empty reason');
  }
  const file = supervisorRequestPath(reqId, stateRoot);
  return withRequestLock(file, () => {
    const current = readRequestFile(file);
    if (!current) throw new Error(`supervisor request not found: ${reqId}`);
    if (current.state !== 'open') {
      throw new Error(`cannot respond to request ${reqId} in state ${current.state}`);
    }
    const now = response.now ?? new Date();
    const updated: SupervisorRequestRecord = {
      ...current,
      state: response.decision,
      ...(response.reason?.trim() ? { responseReason: response.reason.trim() } : {}),
      updatedAt: now.toISOString(),
    };
    writeRequestAtomic(file, updated);
    return updated;
  });
}

export async function completeSupervisorRequest(
  reqId: string,
  completion: { readonly receiptRef: string; readonly now?: Date },
  stateRoot = effectiveInstanceRoot(),
): Promise<SupervisorRequestRecord> {
  if (!completion.receiptRef.trim()) {
    throw new Error('completing a supervisor request requires receiptRef');
  }
  const file = supervisorRequestPath(reqId, stateRoot);
  return withRequestLock(file, () => {
    const current = readRequestFile(file);
    if (!current) throw new Error(`supervisor request not found: ${reqId}`);
    if (current.state !== 'accepted') {
      throw new Error(`cannot complete request ${reqId} in state ${current.state}`);
    }
    const now = completion.now ?? new Date();
    const updated: SupervisorRequestRecord = {
      ...current,
      state: 'done',
      receiptRef: completion.receiptRef.trim(),
      updatedAt: now.toISOString(),
    };
    writeRequestAtomic(file, updated);
    return updated;
  });
}

export function listSupervisorRequests(opts: {
  readonly stateRoot?: string;
  readonly state?: SupervisorRequestState;
  readonly to?: SupervisorRequestTarget;
  readonly from?: SupervisorLoopRef;
} = {}): SupervisorRequestRecord[] {
  const dir = supervisorRequestsDir(opts.stateRoot ?? effectiveInstanceRoot());
  if (!existsSync(dir)) return [];
  const results: SupervisorRequestRecord[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    const record = readRequestFile(join(dir, name));
    if (!record) continue;
    if (opts.state && record.state !== opts.state) continue;
    if (opts.to && record.to !== opts.to) continue;
    if (opts.from && record.from !== opts.from) continue;
    results.push(record);
  }
  return results.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.reqId.localeCompare(b.reqId));
}

/** TTL expiration scanner (consumed by silence-watch to escalate expired requests along ownerOrder). */
export async function scanExpiredSupervisorRequests(opts: {
  readonly stateRoot?: string;
  readonly now?: Date;
} = {}): Promise<SupervisorRequestRecord[]> {
  const stateRoot = opts.stateRoot ?? effectiveInstanceRoot();
  const now = opts.now ?? new Date();
  const nowMs = now.getTime();
  const open = listSupervisorRequests({ stateRoot, state: 'open' });
  const expired: SupervisorRequestRecord[] = [];

  for (const record of open) {
    if (Date.parse(record.deadline) > nowMs) continue;
    const file = supervisorRequestPath(record.reqId, stateRoot);
    const transitioned = await withRequestLock(file, () => {
      const latest = readRequestFile(file);
      if (!latest || latest.state !== 'open' || Date.parse(latest.deadline) > nowMs) return null;
      const next: SupervisorRequestRecord = {
        ...latest,
        state: 'expired',
        updatedAt: now.toISOString(),
      };
      writeRequestAtomic(file, next);
      return next;
    });
    if (transitioned) expired.push(transitioned);
  }
  return expired;
}

/** Map a supervisor request targeted at OP into a deduplicated `msg post --kind req --origin-key <reqId>` payload. */
export function buildOpMailExit(record: SupervisorRequestRecord): OpMailExitPayload {
  return {
    to: 'OP',
    kind: 'req',
    originKey: record.reqId,
    subject: `${record.subject.kind}:${record.subject.id}`,
    body: `[${record.kind}] from=${record.from} signal=${record.signalRef} — ${record.body}`,
    evidenceRefs: [...record.evidenceRefs],
  };
}

/** Map a supervisor request targeted at CEO into a `decisions raise` payload. */
export function buildCeoDecisionExit(record: SupervisorRequestRecord): CeoDecisionExitPayload {
  return {
    category: 'other',
    ref: record.reqId,
    title: `[${record.kind}] ${record.subject.kind}:${record.subject.id} (${record.from})`,
    body: `${record.body} (signal=${record.signalRef})`,
    dueAt: record.deadline,
    evidenceRefs: [...record.evidenceRefs],
  };
}

/** Translate decision-ledger resolution back into `req/v1` response state. */
export function decisionLedgerStatusToRequestState(
  status: 'decided' | 'withdrawn',
): 'accepted' | 'refused' {
  return status === 'decided' ? 'accepted' : 'refused';
}
