// SIM-WORLD supervisors · INQUIRY-RECEPTOR-WEBHOOK (0.4.12 P1 · OP)
// A synthetic homepage POST /api/inquiries goes through the real receptor: inquiry stored, inquiry.received recorded,
// HMAC-signed webhook (public part only) delivered to the real relay receiver, admin GET reads it back.
// Edges: webhook unset / secret unset / network failure keep the receipt identical; tampered body is rejected by relay;
// a non-object payload is rejected and records nothing. Doubles: network (fetch) and clock only.
import { join } from 'node:path';
import { acceptRelayedInquiry, listInquiries, receiveInquiry } from '../../../nexus/api/inquiries/inquiry-receptor.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

const URL_ENV = 'ELANOUS_INQUIRY_WEBHOOK_URL';
const SECRET_ENV = 'ELANOUS_INQUIRY_WEBHOOK_SECRET';

async function sceneInquiryReceptorWebhook(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const homepage = join(ctx.universeRoot, 'homepage');
  const relay = join(ctx.universeRoot, 'relay');
  const now = () => Date.parse('2026-12-11T09:00:00Z');
  const logs: string[] = [];
  const log = (line: string) => logs.push(line);
  const secret = `sim-secret-s${seed}`;
  const env = { [URL_ENV]: 'https://relay.sim.invalid/inquiries', [SECRET_ENV]: secret };
  const payload = {
    name: 'Park Jiwoo',
    email: 'jiwoo@acme.example',
    phone: '010-0000-0001',
    company: 'Acme',
    message: `Pilot for seed ${seed}. Call 010-0000-0001`,
    source: 'homepage',
  };

  const delivered: { status: string; tampered: string }[] = [];
  const relayFetch = async (_url: string, init?: RequestInit): Promise<Response> => {
    const body = String(init?.body);
    const signature = new Headers(init?.headers).get('X-Signature') ?? '';
    const tampered = acceptRelayedInquiry(body.replace('Acme', 'Evil'), signature, { dir: relay, env: { [SECRET_ENV]: secret }, log }).status;
    const out = acceptRelayedInquiry(body, signature, { dir: relay, env: { [SECRET_ENV]: secret }, log });
    delivered.push({ status: out.status, tampered });
    return new Response(null, { status: out.status === 'accepted' ? 202 : 401 });
  };

  const main = await receiveInquiry(payload, { dir: homepage, env, fetch: relayFetch, now, log });
  if (main.status !== 'received') return fail('receive', `expected received, got ${JSON.stringify(main)}`);
  if (main.event.type !== 'inquiry.received' || main.decision !== 'process' || main.event.receivedAt !== '2026-12-11T09:00:00.000Z') {
    return fail('event', `unexpected event ${JSON.stringify(main.event)}`);
  }
  if (main.webhook.status !== 'sent' || JSON.stringify(delivered) !== '[{"status":"accepted","tampered":"rejected"}]') {
    return fail('webhook', `webhook=${JSON.stringify(main.webhook)} delivered=${JSON.stringify(delivered)}`);
  }
  const relayed = listInquiries({ dir: relay });
  if (relayed.items.length !== 1 || relayed.items[0]!.id !== main.id || relayed.items[0]!.source !== 'relay'
    || relayed.items[0]!.inquiry.company !== 'Acme' || relayed.items[0]!.inquiry.domain !== 'acme.example') {
    return fail('relay-pull', JSON.stringify(relayed));
  }
  const relayText = JSON.stringify(relayed);
  if (relayText.includes('jiwoo') || relayText.includes('Park') || relayText.includes('010-0000-0001')) return fail('privacy', relayText);
  if (relayed.items[0]!.inquiry.message !== `Pilot for seed ${seed}. Call [contact removed]`) return fail('privacy-mask', relayText);

  const failing = await receiveInquiry(payload, {
    dir: homepage, env, now, log,
    fetch: async () => { throw new TypeError('sim network down'); },
  });
  const noUrl = await receiveInquiry(payload, { dir: homepage, env: { [SECRET_ENV]: secret }, now, log });
  const noSecret = await receiveInquiry(payload, { dir: homepage, env: { [URL_ENV]: env[URL_ENV] }, now, log });
  const webhooks = [failing, noUrl, noSecret].map((r) => (r.status === 'received' ? `${r.event.type}:${r.decision}:${JSON.stringify(r.webhook)}` : r.status));
  const expected = [
    'inquiry.received:process:{"status":"failed","reason":"TypeError"}',
    'inquiry.received:process:{"status":"skipped","reason":"no-url"}',
    'inquiry.received:process:{"status":"skipped","reason":"no-secret"}',
  ];
  if (JSON.stringify(webhooks) !== JSON.stringify(expected)) return fail('failure-ignored', JSON.stringify(webhooks));

  const rejected = await receiveInquiry('not an object', { dir: homepage, env, now, log });
  if (rejected.status !== 'rejected' || rejected.reason !== 'invalid-payload') return fail('invalid-payload', JSON.stringify(rejected));

  const admin = listInquiries({ dir: homepage });
  if (admin.items.length !== 4 || admin.items.some((i) => i.source !== 'receptor' || i.inquiry.company !== 'Acme')) {
    return fail('admin-get', JSON.stringify(admin));
  }
  if (JSON.stringify(logs.map((l) => l.split(' ')[0])) !== '["[inquiry-relay]","[inquiry-webhook]","[inquiry-webhook]"]') {
    return fail('logs', JSON.stringify(logs));
  }

  ctx.recorder.event('sup:inquiry-receptor-webhook', {
    seed,
    engine: ctx.engine,
    received: admin.items.length,
    relayed: relayed.items.length,
    webhook: main.webhook.status,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'INQUIRY-RECEPTOR-WEBHOOK',
    title: 'INQUIRY-RECEPTOR-WEBHOOK: homepage POST /api/inquiries -> stored + inquiry.received, HMAC-signed public-only webhook to relay (failure ignored), admin GET pull-on-wake',
    run: sceneInquiryReceptorWebhook,
  },
];
