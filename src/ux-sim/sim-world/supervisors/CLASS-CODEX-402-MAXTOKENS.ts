import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { redeemCode } from '../../../kit/compute-grant/client.js';
import { applyClassLlm, codexConfigPath, codexEnvPath } from '../../../kit/compute-grant/codex-setup.js';
import { makeLlmRelay } from '../../../kit/compute-grant/llm-relay.js';
import { COMPUTE_GRANT_POLICY_PATH, parseGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASS-CODEX-402-MAXTOKENS',
  title: 'Class Codex first and follow-up Responses fit the seat reservation',
  async run(ctx) {
    const policy = parseGrantPolicy(parse(readFileSync(COMPUTE_GRANT_POLICY_PATH, 'utf8')));
    const now = () => Date.parse('2027-01-04T01:00:00Z');
    const store = new GrantStore(':memory:', () => new Date(now()));
    try {
      // Public list output prices (USD per token) by class choice name · any other model (the app's own picker) = $40/M.
      const CHOICE_OUT_PRICE: Record<string, number> = { luna: 0.5e-6, terra: 5e-6 };
      for (const [provider, choice] of [['openrouter', 'luna'], ['openrouter-relay', 'luna'], ['openrouter-relay', 'terra']] as const) {
        const home = join(ctx.universeRoot, provider + '-' + choice);
        const classModel = policy.llmKeys[provider]!.codex.choices[choice]!;
        const grant = store.createGrant({ provider, label: 'Simulation', secretRef: 'sim', budgetMicros: 200000, model: classModel,
          perSeatMicros: 100000, expiresAt: '2027-01-04T14:59:59.000Z', allow: ['llm-key'], runsPerHour: 0, concurrent: 0 });
        const key = 'synthetic-' + provider;
        let balance = 0;
        const llmKeysFor = async () => ({
          async create(k: { limitUsd: number }) { balance = k.limitUsd; return { hash: provider, key }; },
          async list() { return []; }, async get() { return null; }, async disable() {}, async enable() {},
        });
        // Reservation = max_output_tokens × the requested model's output price (public list, USD per token). The incident:
        // the desktop app sent its own picker model (Astra) with 65536 → refused on a small seat; the relay pins the class model.
        const seen: unknown[] = [];
        const holds: { maxOutput: number; reserve: number; status: number }[] = [];
        const upstream = async (body: Record<string, unknown>) => {
          seen.push(body.model);
          const maxOutput = Number(body.max_output_tokens ?? 65536);
          const reserve = maxOutput * (body.model === classModel ? CHOICE_OUT_PRICE[choice]! : 40e-6);
          holds.push({ maxOutput, reserve, status: reserve > balance ? 402 : 200 });
          if (reserve > balance) return new Response('Insufficient credit', { status: 402 });
          balance -= 0.01;
          return new Response('event: response.completed\n\n', { headers: { 'content-type': 'text/event-stream' } });
        };
        const common = { store, policy: () => policy, now, llmKeysFor, record: () => {} };
        const llm = makeLlmRelay({ ...common, async fetch(url, init) {
          if (new Headers(init.headers).get('authorization') !== 'Bearer ' + key ||
            url !== policy.llmKeys[provider]!.apiBase + '/responses') return new Response(null, { status: 401 });
          return upstream(await new Response(init.body).json());
        } });
        const relay = makeGrantRelay({ ...common, llm, adapters: {}, keyFor: async () => null, peer: () => 'simulation' });
        const via = (url: string, init?: RequestInit) => relay.handle(new Request(url, init));
        const result = await redeemCode('https://relay.test/g/' + store.share(grant.id, 1, null).code, {
          install: 'simulation-' + ctx.seed, name: 'Desktop', seatsPath: join(home, 'seats.json'), fetch: via,
          onLlm: s => applyClassLlm(s, { home, platform: 'linux', env: {} }),
        });
        if (!result.ok || balance !== 0.10) return { ok: false, diff: provider + ' redemption or seat limit failed' };
        const config = readFileSync(codexConfigPath(home, {}), 'utf8');
        const base = /^base_url = "([^"]+)"/m.exec(config)?.[1];
        const env = /^env_key = "([^"]+)"/m.exec(config)?.[1];
        const credential = readFileSync(codexEnvPath(home, {}), 'utf8').split('\n').find(l => l.startsWith(env + '='))?.split('=')[1];
        const turn = { model: 'app-picker-model', input: 'Hello', stream: true };
        const before = await upstream(turn);
        if (before.status !== 402 || !base || !credential) return { ok: false, diff: 'Missing baseline 402 or Codex settings' };
        for (const input of ['Hello', 'Continue']) {
          const res = await via(base + '/responses', { method: 'POST', headers: { authorization: 'Bearer ' + credential,
            'content-type': 'application/json' }, body: JSON.stringify({ ...turn, input }) });
          ctx.recorder.event('class.reservation', { provider, choice, before: before.status, after: res.status });
          if (!res.ok || !(await res.text()).includes('response.completed')) return { ok: false, diff: provider + '/' + choice + ' HTTP ' + res.status };
          if (seen.at(-1) !== classModel) return { ok: false, diff: provider + '/' + choice + ' upstream model was not the class model' };
        }
        // Edge: $0.05 left — under terra's hold (16384 × $5/M ≈ $0.082), over luna's (≈ $0.008). The relay turn must
        // reach the provider with the capped request and come back 402 for terra only.
        balance = 0.05;
        const low = await via(base + '/responses', { method: 'POST', headers: { authorization: 'Bearer ' + credential,
          'content-type': 'application/json' }, body: JSON.stringify({ ...turn, input: 'Low balance' }) });
        const expectLow = choice === 'terra' ? 402 : 200;
        // the 402 must come from the provider's hold on the relayed request: capped at the policy value, priced at the class model
        const cap = policy.llmKeys['openrouter-relay']!.surfaces.openai!.maxOutputTokens!;
        const hold = holds.at(-1);
        if (!hold || hold.maxOutput !== cap || Math.abs(hold.reserve - cap * CHOICE_OUT_PRICE[choice]!) > 1e-12 || hold.status !== expectLow)
          return { ok: false, diff: provider + '/' + choice + ' low-balance hold ' + JSON.stringify(hold) };
        ctx.recorder.event('class.low-balance', { provider, choice, status: low.status });
        if (low.status !== expectLow) return { ok: false, diff: provider + '/' + choice + ' low balance HTTP ' + low.status + ' (want ' + expectLow + ')' };
      }
      return { ok: true };
    } finally { store.close(); }
  },
}];
