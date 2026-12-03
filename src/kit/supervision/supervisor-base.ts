import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { debug } from '../../debug/log.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import {
  claimIncident,
  createFileIncidentClaimStore,
  withIncidentClaim,
  type IncidentClaim,
  type IncidentClaimStore,
  type SupervisorLoopRef,
} from '../../supervision/incident-claim.js';

export type SupervisorBaseRequestKind =
  | 'claim'
  | 'handoff'
  | 'ask-diagnose'
  | 'ask-repair'
  | 'escalate'
  | 'release';

export type SupervisorBaseTarget = SupervisorLoopRef | `seat:${string}` | 'ceo';

export interface SupervisorBaseDefinition {
  readonly ref: SupervisorLoopRef;
  readonly role: 'primary' | 'healer' | 'observer' | 'watcher';
  readonly authority: readonly string[];
  readonly ownerOrder?: readonly SupervisorLoopRef[];
  readonly defaultLeaseMs?: number;
}

export interface SupervisorBaseSignal {
  readonly schema: 'sig/v1';
  readonly type: string;
  readonly subject: { readonly kind: string; readonly id: string };
  readonly severity: 'info' | 'warn' | 'red';
  readonly evidenceRef: string;
  readonly dedupeKey: string;
  readonly source: SupervisorLoopRef;
  readonly firstSeen: string;
  readonly lastSeen: string;
  readonly count: number;
}

export interface SupervisorBaseRequest {
  readonly schema: 'req/v1';
  readonly reqId: string;
  readonly kind: SupervisorBaseRequestKind;
  readonly from: SupervisorLoopRef;
  readonly to: SupervisorBaseTarget;
  readonly subject: { readonly kind: string; readonly id: string };
  readonly signalRef: string;
  readonly body: string;
  readonly evidenceRefs: readonly string[];
  readonly createdAt: string;
  readonly deadline: string;
  readonly state: 'open' | 'accepted' | 'refused' | 'expired' | 'done';
  readonly responseReason?: string;
  readonly receiptRef?: string;
}

export interface SupervisorHitlOpNotice {
  readonly to: 'OP';
  readonly kind: 'req';
  readonly originKey: string;
  readonly body: string;
  readonly evidenceRefs: readonly string[];
}

export interface SupervisorHitlCeoDecision {
  readonly category: 'other';
  readonly ref: string;
  readonly title: string;
  readonly body: string;
  readonly dueAt: string;
  readonly evidenceRefs: readonly string[];
}

export interface SupervisorBaseOptions {
  readonly definition: SupervisorBaseDefinition;
  readonly stateRoot?: string;
  readonly claimStore?: IncidentClaimStore;
  readonly now?: () => number;
  readonly onOpEscalation?: (notice: SupervisorHitlOpNotice) => void | Promise<void>;
  readonly onCeoEscalation?: (decision: SupervisorHitlCeoDecision) => void | Promise<void>;
}

const VALID_LOOP_REF_RE = /^loop:[a-z][a-z0-9-]*@[1-9]\d*$/u;
const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;

function writeJsonAtomic(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    writeFileSync(tmp, content, 'utf8');
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

/**
 * Shared supervisor platform base (`SUPERVISOR-BASE` · S5):
 * provides unified signal emission, request inbox/outbox, TTL expiry scanning,
 * fenced claim execution (`claimIncident` + `withIncidentClaim`), definition
 * authority checks, and OP/CEO HITL exits so concrete supervisors never re-implement them.
 */
export class SupervisorBase {
  readonly definition: SupervisorBaseDefinition;
  readonly stateRoot: string;
  readonly claimStore: IncidentClaimStore;
  private readonly nowFn: () => number;
  private readonly onOpEscalation?: (notice: SupervisorHitlOpNotice) => void | Promise<void>;
  private readonly onCeoEscalation?: (decision: SupervisorHitlCeoDecision) => void | Promise<void>;

  constructor(options: SupervisorBaseOptions) {
    if (!VALID_LOOP_REF_RE.test(options.definition.ref)) {
      throw new Error(`SupervisorBase requires valid loop ref: ${String(options.definition.ref)}`);
    }
    this.definition = options.definition;
    this.stateRoot = options.stateRoot ?? effectiveInstanceRoot();
    this.claimStore = options.claimStore ?? createFileIncidentClaimStore(this.stateRoot);
    this.nowFn = options.now ?? (() => Date.now());
    this.onOpEscalation = options.onOpEscalation;
    this.onCeoEscalation = options.onCeoEscalation;
  }

  get ref(): SupervisorLoopRef {
    return this.definition.ref;
  }

  hasAuthority(verb: string): boolean {
    return this.definition.authority.includes(verb);
  }

  assertAuthority(verb: string): void {
    if (!this.hasAuthority(verb)) {
      throw new Error(`supervisor ${this.ref} lacks required authority '${verb}'`);
    }
  }

  /** Emit a `sig/v1` signal with 1h dedupe folding into `<stateRoot>/supervision/signals/<date>.jsonl`. */
  emitSignal(input: {
    readonly type: string;
    readonly subject: { readonly kind: string; readonly id: string };
    readonly severity: 'info' | 'warn' | 'red';
    readonly evidenceRef: string;
    readonly signature?: string;
    readonly foldWindowMs?: number;
  }): { readonly signal: SupervisorBaseSignal; readonly folded: boolean } {
    const nowMs = this.nowFn();
    const iso = new Date(nowMs).toISOString();
    const day = iso.slice(0, 10);
    const file = join(this.stateRoot, 'supervision', 'signals', `${day}.jsonl`);
    const dedupeKey = `${input.type}:${input.subject.id}:${input.signature?.trim() || 'default'}`;
    const windowMs = input.foldWindowMs ?? MS_PER_HOUR;

    const existing: SupervisorBaseSignal[] = existsSync(file)
      ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as SupervisorBaseSignal)
      : [];

    let folded = false;
    let record: SupervisorBaseSignal | undefined;
    for (let i = existing.length - 1; i >= 0; i--) {
      const row = existing[i]!;
      if (row.dedupeKey !== dedupeKey) continue;
      const elapsed = nowMs - Date.parse(row.lastSeen);
      if (elapsed >= 0 && elapsed < windowMs) {
        record = { ...row, severity: input.severity, evidenceRef: input.evidenceRef, lastSeen: iso, count: row.count + 1 };
        existing[i] = record;
        folded = true;
        break;
      }
    }
    if (!record) {
      record = {
        schema: 'sig/v1',
        type: input.type,
        subject: input.subject,
        severity: input.severity,
        evidenceRef: input.evidenceRef,
        dedupeKey,
        source: this.ref,
        firstSeen: iso,
        lastSeen: iso,
        count: 1,
      };
      existing.push(record);
    }

    writeJsonAtomic(file, `${existing.map((r) => JSON.stringify(r)).join('\n')}\n`);
    debug.log(`signal.${record.type}`, folded ? 'folded' : 'emitted', record, {
      level: record.severity === 'red' ? 'error' : record.severity === 'warn' ? 'warn' : 'info',
    });
    return { signal: record, folded };
  }

  /** Persist an outbound `req/v1` request under `<stateRoot>/supervision/requests/<reqId>.json`. */
  sendRequest(input: {
    readonly reqId?: string;
    readonly kind: SupervisorBaseRequestKind;
    readonly to: SupervisorBaseTarget;
    readonly subject: { readonly kind: string; readonly id: string };
    readonly signalRef: string;
    readonly body: string;
    readonly evidenceRefs?: readonly string[];
    readonly ttlMs?: number;
  }): SupervisorBaseRequest {
    const nowMs = this.nowFn();
    const defaultTtl = 15 * MS_PER_MINUTE; // 출처: SUPERVISOR-SIGNALS-AND-ACTORS-1118 §3 기본 TTL
    const ttlMs = input.ttlMs ?? defaultTtl;
    const reqId = input.reqId?.trim() || `req-${randomUUID()}`;
    const record: SupervisorBaseRequest = {
      schema: 'req/v1',
      reqId,
      kind: input.kind,
      from: this.ref,
      to: input.to,
      subject: input.subject,
      signalRef: input.signalRef,
      body: input.body,
      evidenceRefs: [...(input.evidenceRefs ?? [])],
      createdAt: new Date(nowMs).toISOString(),
      deadline: new Date(nowMs + ttlMs).toISOString(),
      state: 'open',
    };
    const file = join(this.stateRoot, 'supervision', 'requests', `${reqId}.json`);
    writeJsonAtomic(file, `${JSON.stringify(record, null, 2)}\n`);
    return record;
  }

  /** List requests addressed to this supervisor (`inbox`) or sent by it (`outbox`). */
  listRequests(direction: 'inbox' | 'outbox', state?: SupervisorBaseRequest['state']): SupervisorBaseRequest[] {
    const dir = join(this.stateRoot, 'supervision', 'requests');
    if (!existsSync(dir)) return [];
    const matched: SupervisorBaseRequest[] = [];
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.json')) continue;
      const row = JSON.parse(readFileSync(join(dir, name), 'utf8')) as SupervisorBaseRequest;
      const dirMatch = direction === 'inbox' ? row.to === this.ref : row.from === this.ref;
      if (!dirMatch) continue;
      if (state && row.state !== state) continue;
      matched.push(row);
    }
    return matched.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /** Respond to an open request (`accepted` or `refused` with reason). */
  respondRequest(
    reqId: string,
    decision: 'accepted' | 'refused',
    reason?: string,
  ): SupervisorBaseRequest {
    if (decision === 'refused' && !reason?.trim()) {
      throw new Error('refusing a supervisor request requires a reason');
    }
    const file = join(this.stateRoot, 'supervision', 'requests', `${reqId}.json`);
    const current = JSON.parse(readFileSync(file, 'utf8')) as SupervisorBaseRequest;
    if (current.state !== 'open') {
      throw new Error(`request ${reqId} is not open (state=${current.state})`);
    }
    const updated: SupervisorBaseRequest = {
      ...current,
      state: decision,
      ...(reason?.trim() ? { responseReason: reason.trim() } : {}),
    };
    writeJsonAtomic(file, `${JSON.stringify(updated, null, 2)}\n`);
    return updated;
  }

  /** Scan all open requests under stateRoot and mark those past `deadline` as `expired`. */
  scanExpiredRequests(): SupervisorBaseRequest[] {
    const dir = join(this.stateRoot, 'supervision', 'requests');
    if (!existsSync(dir)) return [];
    const nowMs = this.nowFn();
    const expired: SupervisorBaseRequest[] = [];
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.json')) continue;
      const file = join(dir, name);
      const row = JSON.parse(readFileSync(file, 'utf8')) as SupervisorBaseRequest;
      if (row.state !== 'open' || Date.parse(row.deadline) > nowMs) continue;
      const next: SupervisorBaseRequest = { ...row, state: 'expired' };
      writeJsonAtomic(file, `${JSON.stringify(next, null, 2)}\n`);
      expired.push(next);
    }
    return expired;
  }

  /** Atomically claim an incident and execute `action` under the fenced `withIncidentClaim` guard. */
  async runFenced<T>(
    input: {
      readonly incidentId: string;
      readonly requiredAuthority?: string;
      readonly ownerOrder?: readonly SupervisorLoopRef[];
      readonly leaseMs?: number;
      readonly completeWhen?: (value: T) => boolean;
    },
    action: (claim: IncidentClaim) => T | Promise<T>,
  ): Promise<
    | { readonly ok: true; readonly claim: IncidentClaim; readonly value: T }
    | { readonly ok: false; readonly reason: string; readonly claim: IncidentClaim | null }
  > {
    if (input.requiredAuthority) this.assertAuthority(input.requiredAuthority);
    const ownerOrder = input.ownerOrder ?? this.definition.ownerOrder ?? [this.ref];
    const defaultLease = 30 * MS_PER_MINUTE; // 출처: SUPERVISOR-SIGNALS-AND-ACTORS-1118 §3 claim 임대 30분
    const leaseMs = input.leaseMs ?? this.definition.defaultLeaseMs ?? defaultLease;

    const claimed = await claimIncident(this.claimStore, {
      incidentId: input.incidentId,
      ownerLoopRef: this.ref,
      ownerOrder,
      now: this.nowFn,
      leaseMs,
    });
    if (claimed.disposition === 'denied') {
      return { ok: false, reason: claimed.reason, claim: claimed.claim };
    }

    const fenced = await withIncidentClaim(
      this.claimStore,
      { incidentId: input.incidentId, claimToken: claimed.claim.claimToken, now: this.nowFn },
      () => action(claimed.claim),
      input.completeWhen,
    );
    if (!fenced.current) {
      return { ok: false, reason: 'incident claim fence expired or superseded', claim: claimed.claim };
    }
    return { ok: true, claim: claimed.claim, value: fenced.value };
  }

  /** Standard HITL exit to OP seat (deduplicated via `originKey = reqId`). */
  async escalateToOp(input: {
    readonly reqId?: string;
    readonly subject: { readonly kind: string; readonly id: string };
    readonly signalRef: string;
    readonly body: string;
    readonly evidenceRefs?: readonly string[];
  }): Promise<{ readonly request: SupervisorBaseRequest; readonly notice: SupervisorHitlOpNotice }> {
    const request = this.sendRequest({
      reqId: input.reqId,
      kind: 'escalate',
      to: 'seat:OP',
      subject: input.subject,
      signalRef: input.signalRef,
      body: input.body,
      evidenceRefs: input.evidenceRefs,
    });
    const notice: SupervisorHitlOpNotice = {
      to: 'OP',
      kind: 'req',
      originKey: request.reqId,
      body: `[escalate] from=${this.ref} subject=${input.subject.kind}:${input.subject.id} — ${input.body}`,
      evidenceRefs: request.evidenceRefs,
    };
    if (this.onOpEscalation) await this.onOpEscalation(notice);
    return { request, notice };
  }

  /** Standard HITL exit to CEO (`decisions raise` payload). */
  async escalateToCeo(input: {
    readonly reqId?: string;
    readonly subject: { readonly kind: string; readonly id: string };
    readonly signalRef: string;
    readonly title: string;
    readonly body: string;
    readonly evidenceRefs?: readonly string[];
  }): Promise<{ readonly request: SupervisorBaseRequest; readonly decision: SupervisorHitlCeoDecision }> {
    const request = this.sendRequest({
      reqId: input.reqId,
      kind: 'escalate',
      to: 'ceo',
      subject: input.subject,
      signalRef: input.signalRef,
      body: input.body,
      evidenceRefs: input.evidenceRefs,
    });
    const decision: SupervisorHitlCeoDecision = {
      category: 'other',
      ref: request.reqId,
      title: input.title,
      body: `${input.body} (signal=${input.signalRef})`,
      dueAt: request.deadline,
      evidenceRefs: request.evidenceRefs,
    };
    if (this.onCeoEscalation) await this.onCeoEscalation(decision);
    return { request, decision };
  }
}
