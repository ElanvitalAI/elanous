// CLASS-CHAT-ANSWER-CAP — the class relay held an answer's length on the Codex path only: the chat path kept the Responses field name, which Chat
// Completions does not read, so one chat answer could take the whole seat. The shipped policy, relay and seat table; only the provider is played.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { makeLlmRelay } from '../../../kit/compute-grant/llm-relay.js';
import { COMPUTE_GRANT_POLICY_PATH, parseGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { catalogRouteModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PROVIDER = 'openrouter-relay', MODEL_MAX = 128_000, USD_PER_TOKEN = 5e-6;   // terra: the dearer of the two class models

async function cases(root: string): Promise<Record<string, unknown>> {
  const policy = parseGrantPolicy(parse(readFileSync(COMPUTE_GRANT_POLICY_PATH, 'utf8')));
  const surface = policy.llmKeys[PROVIDER]!.surfaces.openai!, cap = surface.maxOutputTokens!;
  const store = new GrantStore(join(root, 'grants.sqlite'), () => new Date('2027-01-04T04:00:00Z'));
  try {
    const grant = store.createGrant({ provider: PROVIDER, label: 'Simulation', secretRef: 'sim', budgetMicros: 100_000, perSeatMicros: 100_000, model: catalogRouteModelId('terra-openrouter'),
      expiresAt: '2027-01-04T14:59:59.000Z', allow: ['llm-key'], runsPerHour: 0, concurrent: 0 });
    const seat = store.redeem(store.share(grant.id, 1, null).code, 'install-simulation-0001', 'Desktop');
    assert.ok(seat.ok);
    const minted: number[] = [];
    let sent: Record<string, unknown> = {};
    const relay = makeLlmRelay({ store, policy: () => policy, now: () => Date.parse('2027-01-04T04:00:00Z'), record: () => {},
      llmKeysFor: async () => ({ async create(k: { limitUsd: number }) { minted.push(k.limitUsd); return { hash: 'sim', key: 'synthetic' }; }, async list() { return []; }, async get() { return null; }, async disable() {}, async enable() {} }),
      // Like the provider: each path reads its own field names, holds that many tokens of the seat's money, and refuses when it does not fit.
      async fetch(url, init) {
        sent = await new Response(init.body).json() as Record<string, unknown>;
        const named = url.endsWith('/chat/completions') ? [sent.max_tokens, sent.max_completion_tokens] : [sent.max_output_tokens];
        const limit = Math.min(...[...named, MODEL_MAX].filter((x): x is number => typeof x === 'number'));
        return limit * USD_PER_TOKEN > minted[0]! ? new Response('Insufficient credit', { status: 402 }) : new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
      } });
    const ask = async (path: string, body: Record<string, unknown>) => {
      const r = await relay.handle(new Request(`https://relay.test/llm/openai/v1/${path}`, { method: 'POST', headers: { authorization: `Bearer ${seat.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'any', stream: true, ...body }) }));
      return r!.status;
    };
    const hi = { messages: [{ role: 'user', content: 'Hello' }] }, facts: Record<string, unknown> = {};
    // The Elanous chat names no limit at all.
    facts.chat = [await ask('chat/completions', hi), sent.max_tokens, sent.max_output_tokens];
    assert.deepEqual(facts.chat, [200, cap, undefined]);
    for (const field of ['max_tokens', 'max_completion_tokens']) {
      assert.deepEqual([await ask('chat/completions', { ...hi, [field]: MODEL_MAX }), sent[field]], [200, cap]);
      assert.deepEqual([await ask('chat/completions', { ...hi, [field]: 512 }), sent[field]], [200, 512]);   // edge: a smaller one is the tool's own
    }
    assert.equal(await ask('chat/completions', { ...hi, max_tokens: 'all', max_completion_tokens: -1 }), 200);   // edge: neither can be read as a limit
    assert.deepEqual([sent.max_tokens, sent.max_completion_tokens], [cap, cap]);
    assert.deepEqual([await ask('responses', { input: 'Hello' }), sent.max_output_tokens, sent.max_tokens], [200, cap, undefined]);   // Codex as before
    assert.deepEqual(minted, [0.1]);                                    // both paths spend one key, so one limit counts them together
    surface.maxOutputTokens = null;
    facts.withoutTheCap = await ask('chat/completions', hi); assert.equal(facts.withoutTheCap, 402);
    const policy2 = parseGrantPolicy(parse(readFileSync(COMPUTE_GRANT_POLICY_PATH, 'utf8')));
    const store2 = new GrantStore(join(root, 'grants-shared.sqlite'), () => new Date('2027-01-04T04:00:00Z'));
    try {
      const grant2 = store2.createGrant({ provider: PROVIDER, label: 'Simulation shared limit', secretRef: 'sim', budgetMicros: 150_000, perSeatMicros: 150_000, model: catalogRouteModelId('terra-openrouter'),
        expiresAt: '2027-01-04T14:59:59.000Z', allow: ['llm-key'], runsPerHour: 0, concurrent: 0 });
      const seat2 = store2.redeem(store2.share(grant2.id, 1, null).code, 'install-simulation-0002', 'Desktop');
      assert.ok(seat2.ok);
      const balances = new Map<string, number>();
      const seenAuth: Array<string | null> = [];
      const relay2 = makeLlmRelay({ store: store2, policy: () => policy2, now: () => Date.parse('2027-01-04T04:00:00Z'), record: () => {},
        llmKeysFor: async () => ({ async create(k: { limitUsd: number }) { const key = `synthetic-${balances.size + 1}`; balances.set(`Bearer ${key}`, k.limitUsd); return { hash: 'sim', key }; }, async list() { return []; }, async get() { return null; }, async disable() {}, async enable() {} }),
        async fetch(url, init) {
          const auth = new Headers(init.headers).get('authorization');
          seenAuth.push(auth);
          const left = auth ? balances.get(auth) : undefined;
          if (left === undefined) return new Response('Invalid key', { status: 401 });
          const reqBody = await new Response(init.body).json() as Record<string, unknown>;
          const named = url.endsWith('/chat/completions') ? [reqBody.max_tokens, reqBody.max_completion_tokens] : [reqBody.max_output_tokens];
          const limit = Math.min(...[...named, MODEL_MAX].filter((x): x is number => typeof x === 'number'));
          const cost = limit * USD_PER_TOKEN;
          if (cost > left) return new Response('Insufficient credit', { status: 402 });
          balances.set(auth!, left - cost);
          return new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
        } });
      const ask2 = async (path: string, body: Record<string, unknown>) => {
        const r = await relay2.handle(new Request(`https://relay.test/llm/openai/v1/${path}`, { method: 'POST', headers: { authorization: `Bearer ${seat2.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'any', stream: true, ...body }) }));
        return r!.status;
      };
      assert.equal(await ask2('chat/completions', hi), 200);
      assert.equal(await ask2('responses', { input: 'Hello' }), 402);
      assert.deepEqual(seenAuth, ['Bearer synthetic-1', 'Bearer synthetic-1']);
      assert.equal(balances.size, 1);
    } finally { store2.close(); }
    return facts;
  } finally { store.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASS-CHAT-ANSWER-CAP', title: 'A class code holds the length of a chat answer as it does for Codex',
  async run(ctx) {
    try { ctx.recorder.event('class-chat-answer-cap', await cases(ctx.universeRoot)); return { ok: true }; }
    catch (e) { const said = (e instanceof Error ? e.stack ?? e.message : String(e)).replace(/\s*\n\s*/g, ' '); return simWorldFailure(said, said); }
  },
}];
