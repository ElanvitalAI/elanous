import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createClassCode } from '../../../kit/compute-grant/cli.js';
import type { LlmKeysClient } from '../../../kit/compute-grant/llm-keys.js';
import { makeLlmRelay } from '../../../kit/compute-grant/llm-relay.js';
import { COMPUTE_GRANT_POLICY_PATH, parseGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASS-MODEL-LUNA-TERRA',
  title: 'Class codes select the Codex model and cap Responses while preserving Messages',
  async run(ctx) {
    const policy = parseGrantPolicy(parse(readFileSync(COMPUTE_GRANT_POLICY_PATH, 'utf8')));
    const spec = policy.llmKeys['openrouter-relay']!;
    const { luna, terra } = spec.codex.choices;
    const cap = spec.surfaces.openai?.maxOutputTokens;
    if (!luna || !terra || luna === terra || spec.codex.model !== luna || !cap) {
      return { ok: false, diff: 'Expected distinct class choices, Luna by default and a Responses cap' };
    }
    const now = () => Date.parse('2026-12-16T00:00:00Z');
    const store = new GrantStore(join(ctx.universeRoot, 'class-grants.sqlite'), () => new Date(now()));
    try {
      const create = (model?: string) => createClassCode(store, policy, spec, {
        label: 'Simulation', provider: spec.id, secretRef: 'sim-provisioning', keyPrefix: spec.keyNamePrefix,
        budgetMicros: spec.maxPerSeatMicros, perSeatMicros: spec.maxPerSeatMicros, workspace: spec.workspace,
        validFrom: null, expiresAt: '2026-12-17T00:00:00Z', model,
      }, 1, []);
      const invalid = create('unlisted-choice');
      const rows = store.grants().length;
      if (invalid.ok || rows !== 0) return { ok: false, diff: `Unlisted choice accepted=${invalid.ok}, grant rows=${rows}` };
      ctx.recorder.event('class.refused', { rows });

      let minted = 0;
      const provider: LlmKeysClient = {
        async create() { return { hash: `fake-hash-${++minted}`, key: 'fake-seat-key' }; },
        async list() { return []; },
        async get() { return null; },
        async disable() {},
        async enable() {},
      };
      const llm = makeLlmRelay({
        store, policy: () => policy, now, llmKeysFor: async () => provider, record: () => {},
        // Echo only the fields received at the provider boundary, never credentials.
        async fetch(url, init) {
          const { model, max_output_tokens, max_tokens } = await new Response(init.body).json();
          return Response.json({ url, model, max_output_tokens, max_tokens });
        },
      });
      const relay = makeGrantRelay({
        store, llm, policy: () => policy, now, adapters: {}, keyFor: async () => null,
        peer: () => 'sim-device', record: () => {},
      });
      const post = (path: string, body: object, token?: string) => relay.handle(new Request(
        `http://${policy.relay.bind}:${policy.relay.port}/${path}`, {
          method: 'POST', body: JSON.stringify(body),
          headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        }));
      const small = cap - 1;
      for (const [choice, expected, caller] of [[undefined, luna, terra], ['terra', terra, luna]] as const) {
        const alias = choice ?? 'default';
        const made = create(choice);
        if (!made.ok || !made.code || store.grant(made.grant.id)?.model !== expected) {
          return { ok: false, diff: `${alias}: class grant did not persist ${expected}` };
        }
        const response = await post('v1/grant/redeem', { code: made.code, install: `sim-device-${alias}-${ctx.seed}` });
        const seat = await response.json();
        if (!response.ok || !seat.token || seat.grant !== made.grant.id || seat.llm?.model !== expected) {
          return { ok: false, diff: `${alias}: redeem HTTP ${response.status}, expected Codex model ${expected}` };
        }
        ctx.recorder.event('class.redeem', { alias, model: seat.llm.model });
        for (const [tokens, limit] of [[cap + 1, cap], [undefined, cap], [small, small]] as const) {
          const res = await post('llm/openai/v1/responses', { model: caller, input: 'Hello', max_output_tokens: tokens }, seat.token);
          const upstream = await res.json();
          if (!res.ok || upstream.url !== `${spec.surfaces.openai!.upstream}/v1/responses`
            || upstream.model !== expected || upstream.max_output_tokens !== limit) {
            return { ok: false, diff: `${alias}: Responses HTTP ${res.status}, expected ${expected}/${limit}, got ${upstream.model}/${upstream.max_output_tokens}` };
          }
          ctx.recorder.event('class.responses', { alias, tokens, model: upstream.model, limit: upstream.max_output_tokens });
        }
        const messages = await post('llm/anthropic/v1/messages', { model: caller, max_tokens: cap + 1, messages: [] }, seat.token);
        const upstream = await messages.json();
        if (!messages.ok || upstream.url !== `${spec.surfaces.anthropic!.upstream}/v1/messages`
          || upstream.model !== caller || upstream.max_tokens !== cap + 1 || upstream.max_output_tokens !== undefined) {
          return { ok: false, diff: `${alias}: Messages HTTP ${messages.status}, expected unchanged ${caller}/${cap + 1}, got ${upstream.model}/${upstream.max_tokens}` };
        }
        ctx.recorder.event('class.messages', { alias, model: upstream.model, limit: upstream.max_tokens });
      }
      return { ok: true };
    } finally {
      store.close();
    }
  },
}];
