// SIM-WORLD supervisors · GRAPH-TRIGGER-WEBHOOK-PUBLIC:
// Verifies public webhook rate limiting, redelivery idempotency, and rotating secret grace window.
import { join } from 'node:path';
import {
  PublicWebhookIngress,
  createWebhookSecretRing,
  loadPublicWebhookPolicy,
  rotateWebhookSecret,
  signWebhookPayload,
} from '../../../nexus/api/webhook-public-ingress.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const basePolicy = loadPublicWebhookPolicy();
  const policy = { ...basePolicy, rateLimitMaxRequests: 3 }; // 출처: sim-world burst threshold fixture
  let clock = 1_780_000_000_000 + ctx.seed * 10_000;
  let ring = createWebhookSecretRing('v1', `s1-${ctx.seed}`, clock);
  ring = rotateWebhookSecret(ring, 'v2', `s2-${ctx.seed}`, clock, policy);
  let dispatches = 0;

  const ingress = new PublicWebhookIngress({
    policy,
    getSecretRing: () => ring,
    onDispatch: async () => ({ runId: `run-${++dispatches}` }),
    idempotencyStatePath: join(ctx.universeRoot, 'webhook-idem.json'),
    now: () => clock,
  });

  const makeReq = (secret: string, deliveryId: string, bodyObj: unknown) => {
    const body = JSON.stringify(bodyObj);
    const tsSec = Math.floor(clock / 1000);
    return new Request('https://hooks.elanous.test/v1/webhooks/trg', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-webhook-signature': signWebhookPayload(secret, tsSec, body),
        'x-webhook-timestamp': String(tsSec),
        'x-webhook-delivery-id': deliveryId,
        'x-client-id': 'sim-client',
      },
      body,
    });
  };

  // 1. Old rotated secret accepted during grace window.
  const r1 = await ingress.handleRequest(makeReq(`s1-${ctx.seed}`, 'd-1', { step: 1 }), 'trg');
  // 2. Redelivery of d-1 returns duplicate=true with 0 extra dispatches.
  const r2 = await ingress.handleRequest(makeReq(`s2-${ctx.seed}`, 'd-1', { step: 1 }), 'trg');
  // 3. New delivery with v2 accepted.
  const r3 = await ingress.handleRequest(makeReq(`s2-${ctx.seed}`, 'd-2', { step: 2 }), 'trg');
  // 4. 4th request in same rate window hits 429.
  const r4 = await ingress.handleRequest(makeReq(`s2-${ctx.seed}`, 'd-3', { step: 3 }), 'trg');

  // 5. After grace window expires, old secret fails 401.
  clock += policy.secretRotationGraceMs + policy.rateLimitWindowMs + 5_000;
  const r5 = await ingress.handleRequest(makeReq(`s1-${ctx.seed}`, 'd-4', { step: 4 }), 'trg');

  const obs = {
    statuses: [r1.status, r2.status, r3.status, r4.status, r5.status],
    dispatches,
  };
  ctx.recorder.event('sup:graph-trigger-webhook-public', obs);

  const want = {
    statuses: [202, 200, 202, 429, 401],
    dispatches: 2,
  };
  if (JSON.stringify(obs) !== JSON.stringify(want)) {
    return {
      ok: false,
      reason: 'graph-trigger-webhook-public-mismatch',
      diff: JSON.stringify({ obs, want }),
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-GRAPH-TRIGGER-WEBHOOK-PUBLIC',
    title:
      'Public webhook trigger ingress enforces rate limit (429), redelivery idempotency (200 duplicate), and rotating secret grace window (202 -> 401)',
    run: runScene,
  },
];
