/**
 * `BusV1Broker` — authenticated, pointer-only `bus/v1` runtime backed by append-only JSONL
 * with `origin_key`/`eventId` idempotency, `generation` stale-response fencing, audit records
 * for every accepted/refused write, and production `op-context-bus` (`busPost`) bridging.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { busPost } from '../op-context-bus/bus.js';
import {
  authorizeBusV1Write,
  lowerBusV1KindToBusType,
  type BusV1AuthFailureCode,
  type BusV1Envelope,
  type BusV1PermissionsPolicy,
  type HostGrantAuthority,
  type SignedPrincipalGrant,
} from './contract.js';

export interface BusV1AuditEntry {
  readonly at: string;
  readonly verdict: 'accepted' | 'duplicate' | 'refused';
  readonly eventId?: string;
  readonly kind?: string;
  readonly fromRole?: string;
  readonly space?: string;
  readonly grantId?: string;
  readonly code?: BusV1AuthFailureCode | 'stale-generation' | 'duplicate-origin-key';
  readonly reason: string;
}

export type BusV1PublishResult =
  | { readonly ok: true; readonly status: 'accepted' | 'duplicate'; readonly envelope: BusV1Envelope; readonly opBusId?: string }
  | { readonly ok: false; readonly status: 'refused'; readonly code: BusV1AuthFailureCode | 'stale-generation'; readonly reason: string; readonly details?: readonly string[] };

export interface BusV1BrokerOptions {
  readonly stateRoot: string;
  readonly authority: HostGrantAuthority;
  readonly policy: BusV1PermissionsPolicy;
  /** Also bridge accepted `bus/v1` envelopes into production `op-context-bus` (`busPost`). Default true. */
  readonly bridgeOpContextBus?: boolean;
}

export class BusV1Broker {
  private readonly stateRoot: string;
  private readonly authority: HostGrantAuthority;
  private readonly policy: BusV1PermissionsPolicy;
  private readonly bridgeOpBus: boolean;
  private readonly seenOriginKeys = new Map<string, BusV1Envelope>();
  private readonly seenEventIds = new Map<string, BusV1Envelope>();
  private readonly maxGenerationByScope = new Map<string, number>();
  private readonly auditLog: BusV1AuditEntry[] = [];

  constructor(opts: BusV1BrokerOptions) {
    this.stateRoot = opts.stateRoot;
    this.authority = opts.authority;
    this.policy = opts.policy;
    this.bridgeOpBus = opts.bridgeOpContextBus !== false;
    mkdirSync(join(this.stateRoot, 'bus-v1'), { recursive: true });
    this.hydrateFromDisk();
  }

  private spaceLogPath(space: string): string {
    return join(this.stateRoot, 'bus-v1', `${space}.jsonl`);
  }

  private auditLogPath(): string {
    return join(this.stateRoot, 'bus-v1', 'audit.jsonl');
  }

  private scopeGenKey(env: BusV1Envelope): string {
    return `${env.space}:${env.correlationId}`;
  }

  private hydrateFromDisk(): void {
    const auditFile = this.auditLogPath();
    if (existsSync(auditFile)) {
      for (const line of readFileSync(auditFile, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try { this.auditLog.push(JSON.parse(line) as BusV1AuditEntry); } catch { /* skip torn line */ }
      }
    }
  }

  private recordAudit(entry: BusV1AuditEntry): void {
    this.auditLog.push(entry);
    appendFileSync(this.auditLogPath(), `${JSON.stringify(entry)}\n`, 'utf8');
  }

  publish(rawEnvelope: unknown, grant: SignedPrincipalGrant | null | undefined, nowMs: number = Date.now()): BusV1PublishResult {
    const nowIso = new Date(nowMs).toISOString();
    const auth = authorizeBusV1Write(rawEnvelope, grant, this.authority, this.policy, nowMs);
    const partial = rawEnvelope && typeof rawEnvelope === 'object' ? rawEnvelope as Record<string, unknown> : {};

    if (!auth.ok) {
      this.recordAudit({
        at: nowIso,
        verdict: 'refused',
        ...(typeof partial.eventId === 'string' ? { eventId: partial.eventId } : {}),
        ...(typeof partial.kind === 'string' ? { kind: partial.kind } : {}),
        ...(typeof partial.fromRole === 'string' ? { fromRole: partial.fromRole } : {}),
        ...(typeof partial.space === 'string' ? { space: partial.space } : {}),
        ...(grant?.grantId ? { grantId: grant.grantId } : {}),
        code: auth.code,
        reason: auth.reason,
      });
      return { ok: false, status: 'refused', code: auth.code, reason: auth.reason, ...(auth.details ? { details: auth.details } : {}) };
    }

    const env = rawEnvelope as BusV1Envelope;
    // Idempotency by origin_key or eventId
    const existing = this.seenOriginKeys.get(env.origin_key) ?? this.seenEventIds.get(env.eventId);
    if (existing) {
      this.recordAudit({
        at: nowIso,
        verdict: 'duplicate',
        eventId: env.eventId,
        kind: env.kind,
        fromRole: env.fromRole,
        space: env.space,
        grantId: auth.grantId,
        code: 'duplicate-origin-key',
        reason: `idempotent duplicate of ${existing.eventId}`,
      });
      return { ok: true, status: 'duplicate', envelope: existing };
    }

    // Generation fence: reject late/stale generation events on the same (space, correlationId)
    const genKey = this.scopeGenKey(env);
    const highest = this.maxGenerationByScope.get(genKey);
    if (highest !== undefined && env.generation < highest) {
      const reason = `stale generation ${env.generation} < current ${highest} for ${genKey}`;
      this.recordAudit({
        at: nowIso,
        verdict: 'refused',
        eventId: env.eventId,
        kind: env.kind,
        fromRole: env.fromRole,
        space: env.space,
        grantId: auth.grantId,
        code: 'stale-generation',
        reason,
      });
      return { ok: false, status: 'refused', code: 'stale-generation', reason };
    }

    this.maxGenerationByScope.set(genKey, env.generation);
    this.seenOriginKeys.set(env.origin_key, env);
    this.seenEventIds.set(env.eventId, env);
    appendFileSync(this.spaceLogPath(env.space), `${JSON.stringify(env)}\n`, 'utf8');

    let opBusId: string | undefined;
    if (this.bridgeOpBus) {
      const refs = [
        `busv1:${env.eventId}`,
        `kind:${env.kind}`,
        `from:${env.fromRole}`,
        `to:${env.toRole}`,
        `gen:${env.generation}`,
        ...env.evidenceRefs,
        ...(env.boardRef ? [env.boardRef] : []),
        ...(env.decisionRef ? [env.decisionRef] : []),
      ];
      const loweredType = lowerBusV1KindToBusType(env.kind);
      const posted = busPost(
        this.stateRoot,
        {
          type: loweredType,
          from: env.fromRole,
          body: `[bus/v1 ${env.kind}] corr=${env.correlationId} origin=${env.origin_key}`,
          refs,
          source: 'bus-v1',
          ...(loweredType === 'commitment'
            ? { owner: env.fromRole, doneWhen: env.boardRef ?? env.decisionRef ?? env.correlationId, ...(env.deadline ? { due: env.deadline } : {}) }
            : {}),
        },
        { space: env.space, now: nowMs },
      );
      opBusId = posted.kind === 'posted' ? posted.entry.id : posted.id;
    }

    this.recordAudit({
      at: nowIso,
      verdict: 'accepted',
      eventId: env.eventId,
      kind: env.kind,
      fromRole: env.fromRole,
      space: env.space,
      grantId: auth.grantId,
      reason: `accepted (${auth.profile})`,
    });

    return { ok: true, status: 'accepted', envelope: env, ...(opBusId ? { opBusId } : {}) };
  }

  readSpace(space: string): BusV1Envelope[] {
    const file = this.spaceLogPath(space);
    if (!existsSync(file)) return [];
    const out: BusV1Envelope[] = [];
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      out.push(JSON.parse(line) as BusV1Envelope);
    }
    return out;
  }

  audit(): readonly BusV1AuditEntry[] {
    return this.auditLog;
  }
}
