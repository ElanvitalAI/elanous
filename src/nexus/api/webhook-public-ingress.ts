// GRAPH-TRIGGER-WEBHOOK-PUBLIC (0.4.12 P1):
// Public webhook trigger ingress hardening:
// - Per-trigger/client sliding-window rate limiting (HTTP 429 + Retry-After)
// - Delivery-ID redelivery idempotency with TTL + optional atomic disk persistence
// - Rotating HMAC-SHA256 secrets with bounded grace window & timestamp replay protection

import { createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { jsonResponse } from './json-response.js';

export interface PublicWebhookPolicy {
  readonly schema: number;
  readonly policyId: string;
  readonly cellId: string;
  readonly rateLimitWindowMs: number;
  readonly rateLimitMaxRequests: number;
  readonly idempotencyTtlMs: number;
  readonly maxPayloadBytes: number;
  readonly signatureTimestampSkewMs: number;
  readonly secretRotationGraceMs: number;
  readonly requireIdempotencyKey: boolean;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../../graphs/policies/graph-trigger-webhook-public.yaml',
);

export function loadPublicWebhookPolicy(
  policyPath = DEFAULT_POLICY_PATH,
): PublicWebhookPolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Partial<PublicWebhookPolicy> | null;
  if (!raw || typeof raw !== 'object') {
    throw new Error(`graph-trigger-webhook-public policy invalid at ${policyPath}`);
  }
  const requiredPositives: readonly (keyof PublicWebhookPolicy)[] = [
    'rateLimitWindowMs',
    'rateLimitMaxRequests',
    'idempotencyTtlMs',
    'maxPayloadBytes',
    'signatureTimestampSkewMs',
    'secretRotationGraceMs',
  ];
  for (const key of requiredPositives) {
    const val = raw[key];
    if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) {
      throw new Error(`graph-trigger-webhook-public policy ${String(key)} must be positive`);
    }
  }
  return {
    schema: typeof raw.schema === 'number' ? raw.schema : 1,
    policyId: typeof raw.policyId === 'string' ? raw.policyId : 'graph-trigger-webhook-public',
    cellId: typeof raw.cellId === 'string' ? raw.cellId : 'GRAPH-TRIGGER-WEBHOOK-PUBLIC',
    rateLimitWindowMs: Math.floor(raw.rateLimitWindowMs as number),
    rateLimitMaxRequests: Math.floor(raw.rateLimitMaxRequests as number),
    idempotencyTtlMs: Math.floor(raw.idempotencyTtlMs as number),
    maxPayloadBytes: Math.floor(raw.maxPayloadBytes as number),
    signatureTimestampSkewMs: Math.floor(raw.signatureTimestampSkewMs as number),
    secretRotationGraceMs: Math.floor(raw.secretRotationGraceMs as number),
    requireIdempotencyKey: raw.requireIdempotencyKey !== false,
  };
}

export interface WebhookSecretVersion {
  readonly version: string;
  readonly secret: string;
  readonly activatedAtMs: number;
}

export interface RetiredWebhookSecret extends WebhookSecretVersion {
  readonly retiredAtMs: number;
  readonly expiresAtMs: number;
}

export interface WebhookSecretRing {
  readonly current: WebhookSecretVersion;
  readonly previous?: RetiredWebhookSecret;
}

export function createWebhookSecretRing(
  version: string,
  secret: string,
  nowMs: number,
): WebhookSecretRing {
  if (!version.trim() || !secret.trim()) {
    throw new Error('webhook secret version and value must be non-empty');
  }
  return {
    current: { version: version.trim(), secret, activatedAtMs: nowMs },
  };
}

export function rotateWebhookSecret(
  ring: WebhookSecretRing,
  nextVersion: string,
  nextSecret: string,
  nowMs: number,
  policy: PublicWebhookPolicy = loadPublicWebhookPolicy(),
): WebhookSecretRing {
  if (!nextVersion.trim() || !nextSecret.trim()) {
    throw new Error('next webhook secret version and value must be non-empty');
  }
  if (nextVersion.trim() === ring.current.version) {
    throw new Error(`next webhook secret version '${nextVersion}' must differ from current`);
  }
  return {
    current: { version: nextVersion.trim(), secret: nextSecret, activatedAtMs: nowMs },
    previous: {
      ...ring.current,
      retiredAtMs: nowMs,
      expiresAtMs: nowMs + policy.secretRotationGraceMs,
    },
  };
}

export function signWebhookPayload(secret: string, timestampSec: number, rawBody: string): string {
  const mac = createHmac('sha256', secret)
    .update(`${timestampSec}.${rawBody}`, 'utf8')
    .digest('hex');
  return `sha256=${mac}`;
}

export interface SignatureVerifyResult {
  readonly ok: boolean;
  readonly matchedVersion?: string;
  readonly usedPreviousGrace?: boolean;
  readonly reason?:
    | 'missing_signature'
    | 'missing_timestamp'
    | 'invalid_timestamp'
    | 'timestamp_skew_exceeded'
    | 'signature_mismatch';
}

function constantTimeHexEq(expectedHex: string, providedHex: string): boolean {
  const a = Buffer.from(expectedHex, 'utf8');
  const b = Buffer.from(providedHex, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Verify a rotating HMAC-SHA256 webhook signature and timestamp replay window.
 */
export function verifyWebhookSignature(
  ring: WebhookSecretRing,
  signatureHeader: string | null,
  timestampHeader: string | null,
  rawBody: string,
  nowMs: number,
  policy: PublicWebhookPolicy = loadPublicWebhookPolicy(),
): SignatureVerifyResult {
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) {
    return { ok: false, reason: 'missing_signature' };
  }
  if (!timestampHeader || !timestampHeader.trim()) {
    return { ok: false, reason: 'missing_timestamp' };
  }
  const tsSec = Number(timestampHeader.trim());
  if (!Number.isInteger(tsSec) || tsSec <= 0) {
    return { ok: false, reason: 'invalid_timestamp' };
  }
  const tsMs = tsSec * 1000;
  if (Math.abs(nowMs - tsMs) > policy.signatureTimestampSkewMs) {
    return { ok: false, reason: 'timestamp_skew_exceeded' };
  }

  const expectedCurrent = signWebhookPayload(ring.current.secret, tsSec, rawBody);
  if (constantTimeHexEq(expectedCurrent, signatureHeader)) {
    return {
      ok: true,
      matchedVersion: ring.current.version,
      usedPreviousGrace: false,
    };
  }

  if (ring.previous && nowMs <= ring.previous.expiresAtMs) {
    const expectedPrev = signWebhookPayload(ring.previous.secret, tsSec, rawBody);
    if (constantTimeHexEq(expectedPrev, signatureHeader)) {
      return {
        ok: true,
        matchedVersion: ring.previous.version,
        usedPreviousGrace: true,
      };
    }
  }

  return { ok: false, reason: 'signature_mismatch' };
}

export interface IdempotencyRecord {
  readonly triggerId: string;
  readonly deliveryId: string;
  readonly runId: string;
  readonly acceptedAtMs: number;
  readonly expiresAtMs: number;
}

export interface WebhookDispatchInput {
  readonly triggerId: string;
  readonly deliveryId: string;
  readonly payload: unknown;
  readonly rawBody: string;
  readonly secretVersion: string;
  readonly usedPreviousGrace: boolean;
  readonly receivedAtMs: number;
}

export interface PublicWebhookIngressOpts {
  readonly policy?: PublicWebhookPolicy;
  readonly getSecretRing: (triggerId: string) => WebhookSecretRing | undefined;
  readonly onDispatch: (input: WebhookDispatchInput) => Promise<{ readonly runId: string }>;
  readonly idempotencyStatePath?: string;
  readonly now?: () => number;
}

/**
 * Hardened public webhook ingress providing rate limiting, delivery-ID redelivery idempotency,
 * payload ceiling enforcement, and rotating HMAC secret verification.
 */
export class PublicWebhookIngress {
  private readonly policy: PublicWebhookPolicy;
  private readonly getSecretRing: (triggerId: string) => WebhookSecretRing | undefined;
  private readonly onDispatch: (input: WebhookDispatchInput) => Promise<{ readonly runId: string }>;
  private readonly idempotencyStatePath?: string;
  private readonly now: () => number;
  private readonly rateBuckets = new Map<string, number[]>();
  private readonly deliveries = new Map<string, IdempotencyRecord>();

  constructor(opts: PublicWebhookIngressOpts) {
    this.policy = opts.policy ?? loadPublicWebhookPolicy();
    this.getSecretRing = opts.getSecretRing;
    this.onDispatch = opts.onDispatch;
    this.now = opts.now ?? (() => Date.now());
    if (opts.idempotencyStatePath !== undefined) {
      this.idempotencyStatePath = opts.idempotencyStatePath;
    }
    this.loadIdempotencyStore();
  }

  private loadIdempotencyStore(): void {
    if (!this.idempotencyStatePath || !existsSync(this.idempotencyStatePath)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.idempotencyStatePath, 'utf8')) as {
        readonly records?: readonly IdempotencyRecord[];
      };
      if (Array.isArray(parsed.records)) {
        for (const rec of parsed.records) {
          this.deliveries.set(`${rec.triggerId}:${rec.deliveryId}`, rec);
        }
      }
    } catch {
      // Fall back to empty cache on corrupt file.
    }
  }

  private persistIdempotencyStore(): void {
    if (!this.idempotencyStatePath) return;
    mkdirSync(dirname(this.idempotencyStatePath), { recursive: true });
    const tmp = `${this.idempotencyStatePath}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(
      tmp,
      JSON.stringify({ schema: this.policy.schema, records: [...this.deliveries.values()] }, null, 2) +
        '\n',
      'utf8',
    );
    renameSync(tmp, this.idempotencyStatePath);
  }

  private pruneExpiredDeliveries(nowMs: number): void {
    for (const [k, rec] of this.deliveries.entries()) {
      if (nowMs > rec.expiresAtMs) this.deliveries.delete(k);
    }
  }

  private checkRateLimit(bucketKey: string, nowMs: number): { readonly allowed: boolean; readonly retryAfterSec: number } {
    const windowStart = nowMs - this.policy.rateLimitWindowMs;
    const prev = this.rateBuckets.get(bucketKey) ?? [];
    const active = prev.filter((ts) => ts > windowStart);
    if (active.length >= this.policy.rateLimitMaxRequests) {
      this.rateBuckets.set(bucketKey, active);
      const oldest = active[0] ?? nowMs;
      const retryAfterMs = Math.max(1000, oldest + this.policy.rateLimitWindowMs - nowMs);
      return { allowed: false, retryAfterSec: Math.ceil(retryAfterMs / 1000) };
    }
    active.push(nowMs);
    this.rateBuckets.set(bucketKey, active);
    return { allowed: true, retryAfterSec: 0 };
  }

  async handleRequest(req: Request, triggerId: string): Promise<Response> {
    const nowMs = this.now();
    const ring = this.getSecretRing(triggerId);
    if (!ring) {
      return jsonResponse({ error: 'unknown_trigger' }, 404);
    }

    const clientKey =
      req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      req.headers.get('x-client-id')?.trim() ||
      'public';
    const rate = this.checkRateLimit(`${triggerId}:${clientKey}`, nowMs);
    if (!rate.allowed) {
      const resp = jsonResponse(
        { error: 'rate_limit_exceeded', retryAfterSec: rate.retryAfterSec },
        429,
      );
      resp.headers.set('retry-after', String(rate.retryAfterSec));
      return resp;
    }

    const rawBody = await req.text();
    const payloadBytes = Buffer.byteLength(rawBody, 'utf8');
    if (payloadBytes > this.policy.maxPayloadBytes) {
      return jsonResponse(
        { error: 'payload_too_large', maxPayloadBytes: this.policy.maxPayloadBytes },
        413,
      );
    }

    const verify = verifyWebhookSignature(
      ring,
      req.headers.get('x-webhook-signature'),
      req.headers.get('x-webhook-timestamp'),
      rawBody,
      nowMs,
      this.policy,
    );
    if (!verify.ok) {
      return jsonResponse({ error: 'unauthorized', reason: verify.reason }, 401);
    }

    const deliveryId =
      req.headers.get('x-webhook-delivery-id')?.trim() ||
      req.headers.get('x-idempotency-key')?.trim() ||
      '';
    if (this.policy.requireIdempotencyKey && !deliveryId) {
      return jsonResponse({ error: 'missing_idempotency_key' }, 400);
    }

    let payload: unknown = {};
    if (rawBody.trim()) {
      try {
        payload = JSON.parse(rawBody);
      } catch {
        return jsonResponse({ error: 'invalid_json_body' }, 400);
      }
    }

    this.pruneExpiredDeliveries(nowMs);
    const key = `${triggerId}:${deliveryId}`;
    const existing = deliveryId ? this.deliveries.get(key) : undefined;
    if (existing) {
      return jsonResponse(
        {
          accepted: true,
          duplicate: true,
          deliveryId: existing.deliveryId,
          runId: existing.runId,
        },
        200,
      );
    }

    const dispatched = await this.onDispatch({
      triggerId,
      deliveryId,
      payload,
      rawBody,
      secretVersion: verify.matchedVersion!,
      usedPreviousGrace: verify.usedPreviousGrace === true,
      receivedAtMs: nowMs,
    });

    if (deliveryId) {
      this.deliveries.set(key, {
        triggerId,
        deliveryId,
        runId: dispatched.runId,
        acceptedAtMs: nowMs,
        expiresAtMs: nowMs + this.policy.idempotencyTtlMs,
      });
      this.persistIdempotencyStore();
    }

    return jsonResponse(
      {
        accepted: true,
        duplicate: false,
        deliveryId,
        runId: dispatched.runId,
        secretVersion: verify.matchedVersion,
        usedPreviousGrace: verify.usedPreviousGrace === true,
      },
      202,
    );
  }
}
