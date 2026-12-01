import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  PublicWebhookIngress,
  createWebhookSecretRing,
  loadPublicWebhookPolicy,
  rotateWebhookSecret,
  signWebhookPayload,
  type WebhookSecretRing,
} from './webhook-public-ingress.js';

function makeSignedRequest(opts: {
  secret: string;
  timestampSec: number;
  body: string;
  deliveryId?: string;
  clientId?: string;
  overrideSignature?: string;
}): Request {
  const sig =
    opts.overrideSignature ?? signWebhookPayload(opts.secret, opts.timestampSec, opts.body);
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-webhook-signature': sig,
    'x-webhook-timestamp': String(opts.timestampSec),
  };
  if (opts.deliveryId !== undefined) headers['x-webhook-delivery-id'] = opts.deliveryId;
  if (opts.clientId !== undefined) headers['x-client-id'] = opts.clientId;
  return new Request('https://hooks.elanous.test/v1/webhooks/trg-1', {
    method: 'POST',
    headers,
    body: opts.body,
  });
}

describe('GRAPH-TRIGGER-WEBHOOK-PUBLIC', () => {
  test('loads declarative policy YAML with rate-limit, idempotency, and rotation grace defaults', () => {
    const policy = loadPublicWebhookPolicy();
    expect(policy.cellId).toBe('GRAPH-TRIGGER-WEBHOOK-PUBLIC');
    expect(policy.requireIdempotencyKey).toBe(true);
    expect(policy.rateLimitMaxRequests).toBe(60);
    expect(policy.secretRotationGraceMs).toBe(86_400_000);
  });

  test('enforces redelivery idempotency across restarts and prevents duplicate graph dispatches', async () => {
    const policy = loadPublicWebhookPolicy();
    const dir = mkdtempSync(join(tmpdir(), 'webhook-public-idem-'));
    const statePath = join(dir, 'deliveries.json');
    const nowMs = 1_750_000_000_000;
    const tsSec = Math.floor(nowMs / 1000);
    const ring = createWebhookSecretRing('v1', 'sec-alpha-1', nowMs);
    let dispatches = 0;

    try {
      const ingress1 = new PublicWebhookIngress({
        policy,
        getSecretRing: (id) => (id === 'trg-1' ? ring : undefined),
        onDispatch: async () => {
          dispatches += 1;
          return { runId: `run-${dispatches}` };
        },
        idempotencyStatePath: statePath,
        now: () => nowMs,
      });

      const body = JSON.stringify({ event: 'push', seq: 1 });
      const r1 = await ingress1.handleRequest(
        makeSignedRequest({ secret: 'sec-alpha-1', timestampSec: tsSec, body, deliveryId: 'del-1' }),
        'trg-1',
      );
      expect(r1.status).toBe(202);
      const j1 = (await r1.json()) as { duplicate: boolean; runId: string };
      expect(j1.duplicate).toBe(false);
      expect(j1.runId).toBe('run-1');

      // Reload fresh instance from disk and redeliver same deliveryId -> HTTP 200 duplicate, 0 new dispatches.
      const ingress2 = new PublicWebhookIngress({
        policy,
        getSecretRing: (id) => (id === 'trg-1' ? ring : undefined),
        onDispatch: async () => {
          dispatches += 1;
          return { runId: `run-${dispatches}` };
        },
        idempotencyStatePath: statePath,
        now: () => nowMs + 5_000,
      });
      const r2 = await ingress2.handleRequest(
        makeSignedRequest({ secret: 'sec-alpha-1', timestampSec: tsSec, body, deliveryId: 'del-1' }),
        'trg-1',
      );
      expect(r2.status).toBe(200);
      const j2 = (await r2.json()) as { duplicate: boolean; runId: string };
      expect(j2.duplicate).toBe(true);
      expect(j2.runId).toBe('run-1');
      expect(dispatches).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('supports rotating secrets within grace window and rejects retired secret after grace expires', async () => {
    const policy = loadPublicWebhookPolicy();
    let clock = 1_760_000_000_000;
    let ring: WebhookSecretRing = createWebhookSecretRing('v1', 'sec-old', clock);
    ring = rotateWebhookSecret(ring, 'v2', 'sec-new', clock, policy);

    let seq = 0;
    const ingress = new PublicWebhookIngress({
      policy,
      getSecretRing: () => ring,
      onDispatch: async () => ({ runId: `r-${++seq}` }),
      now: () => clock,
    });

    const body = JSON.stringify({ ping: true });
    // Old secret still accepted during grace window.
    const rOld = await ingress.handleRequest(
      makeSignedRequest({ secret: 'sec-old', timestampSec: Math.floor(clock / 1000), body, deliveryId: 'd-old' }),
      'trg-rot',
    );
    expect(rOld.status).toBe(202);
    const jOld = (await rOld.json()) as { secretVersion: string; usedPreviousGrace: boolean };
    expect(jOld.secretVersion).toBe('v1');
    expect(jOld.usedPreviousGrace).toBe(true);

    // New secret accepted natively.
    const rNew = await ingress.handleRequest(
      makeSignedRequest({ secret: 'sec-new', timestampSec: Math.floor(clock / 1000), body, deliveryId: 'd-new' }),
      'trg-rot',
    );
    expect(rNew.status).toBe(202);
    const jNew = (await rNew.json()) as { secretVersion: string; usedPreviousGrace: boolean };
    expect(jNew.secretVersion).toBe('v2');
    expect(jNew.usedPreviousGrace).toBe(false);

    // After rotation grace expires, old secret fails closed with HTTP 401.
    clock += policy.secretRotationGraceMs + 10_000;
    const rExpired = await ingress.handleRequest(
      makeSignedRequest({ secret: 'sec-old', timestampSec: Math.floor(clock / 1000), body, deliveryId: 'd-exp' }),
      'trg-rot',
    );
    expect(rExpired.status).toBe(401);
  });

  test('enforces sliding-window rate limit (429 + Retry-After), timestamp skew (401), and missing deliveryId (400)', async () => {
    const basePolicy = loadPublicWebhookPolicy();
    const tightPolicy = { ...basePolicy, rateLimitMaxRequests: 2 }; // 출처: test burst threshold fixture
    let clock = 1_770_000_000_000;
    const ring = createWebhookSecretRing('v1', 'sec-rl', clock);

    const ingress = new PublicWebhookIngress({
      policy: tightPolicy,
      getSecretRing: () => ring,
      onDispatch: async () => ({ runId: 'r-ok' }),
      now: () => clock,
    });

    const body = JSON.stringify({ ok: 1 });
    const tsSec = Math.floor(clock / 1000);

    // First 2 requests pass.
    const a = await ingress.handleRequest(
      makeSignedRequest({ secret: 'sec-rl', timestampSec: tsSec, body, deliveryId: 'd1', clientId: 'c1' }),
      'trg-rl',
    );
    const b = await ingress.handleRequest(
      makeSignedRequest({ secret: 'sec-rl', timestampSec: tsSec, body, deliveryId: 'd2', clientId: 'c1' }),
      'trg-rl',
    );
    expect(a.status).toBe(202);
    expect(b.status).toBe(202);

    // 3rd request within window hits 429 with Retry-After.
    const c = await ingress.handleRequest(
      makeSignedRequest({ secret: 'sec-rl', timestampSec: tsSec, body, deliveryId: 'd3', clientId: 'c1' }),
      'trg-rl',
    );
    expect(c.status).toBe(429);
    expect(c.headers.get('retry-after')).toBeTruthy();

    // Advance past rate-limit window; stale timestamp rejected 401; missing deliveryId rejected 400.
    clock += tightPolicy.rateLimitWindowMs + 1_000;
    const stale = await ingress.handleRequest(
      makeSignedRequest({
        secret: 'sec-rl',
        timestampSec: Math.floor((clock - tightPolicy.signatureTimestampSkewMs - 60_000) / 1000),
        body,
        deliveryId: 'd4',
        clientId: 'c1',
      }),
      'trg-rl',
    );
    expect(stale.status).toBe(401);

    const noIdem = await ingress.handleRequest(
      makeSignedRequest({
        secret: 'sec-rl',
        timestampSec: Math.floor(clock / 1000),
        body,
        clientId: 'c1',
      }),
      'trg-rl',
    );
    expect(noIdem.status).toBe(400);
  });
});
