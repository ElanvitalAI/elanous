import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { redeemCode } from '../../../kit/compute-grant/client.js';
import { applyClassLlm, codexConfigPath, codexEnvPath } from '../../../kit/compute-grant/codex-setup.js';
import { makeLlmRelay } from '../../../kit/compute-grant/llm-relay.js';
import { COMPUTE_GRANT_POLICY_PATH, parseGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { catalogModelId, catalogRouteModelId } from '../../../kit/resource-facts/llm-catalog.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASS-CODEX-DIRECT-TERRA-RESERVATION',
  title: 'Codex 26.1215 first class conversation fits the available credit',
  async run(ctx) {
    const policy = parseGrantPolicy(parse(readFileSync(COMPUTE_GRANT_POLICY_PATH, 'utf8')));
    const now = () => Date.parse('2027-01-04T01:00:00Z');
    const store = new GrantStore(join(ctx.universeRoot, 'grants.sqlite'), () => new Date(now()));
    try {
      // Use Terra so either an uncapped request or a picker-model leak exceeds the $0.10 seat.
      const provider = 'openrouter';
      const model = catalogRouteModelId('terra-openrouter');
      // Any other picker model the client may send; the relay must pin it to the grant model.
      const picker = `openai/${catalogModelId('astra')}`;
      const grant = store.createGrant({ provider, label: 'Simulation', secretRef: 'sim', budgetMicros: 200000, model,
        perSeatMicros: 100000, expiresAt: '2027-01-04T14:59:59.000Z', allow: ['llm-key'], runsPerHour: 0, concurrent: 0 });
      let balance = 0;
      const llmKeysFor = async () => ({
        async create(k: { limitUsd: number }) { balance = k.limitUsd; return { hash: 'sim', key: 'synthetic-seat' }; },
        async list() { return []; }, async get() { return null; }, async disable() {}, async enable() {},
      });
      const common = { store, policy: () => policy, now, llmKeysFor, record: () => {} };
      const llm = makeLlmRelay({ ...common, async fetch(url, init) {
        if (url !== 'https://openrouter.ai/api/v1/responses' ||
          new Headers(init.headers).get('authorization') !== 'Bearer synthetic-seat') return new Response(null, { status: 401 });
        const body = await new Response(init.body).json();
        const limit = body.max_output_tokens ?? 65536;
        const reserve = limit * (body.model === model ? 5e-6 : 40e-6);
        ctx.recorder.event('class.reservation', { model: body.model, limit, reserve, balance });
        if (reserve > balance) return new Response('Insufficient credit', { status: 402 });
        if (body.model !== model || limit !== 16384 || body.input !== 'Hello' || body.stream !== true)
          return new Response('Unexpected first turn', { status: 400 });
        return new Response('event: response.completed\ndata: {"type":"response.completed"}\n\n',
          { headers: { 'content-type': 'text/event-stream' } });
      } });
      const home = ctx.universeRoot;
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
      if (!base || !credential) return { ok: false, diff: 'Missing redeemed Codex settings' };
      const turn = (max_output_tokens?: number) => via(base + '/responses', {
        method: 'POST', headers: { authorization: 'Bearer ' + credential, 'content-type': 'application/json' },
        body: JSON.stringify({ model: picker, input: 'Hello', stream: true, max_output_tokens }),
      });
      for (const limit of [undefined, 65536]) {
        const res = await turn(limit);
        if (res.status !== 200 || !(await res.text()).includes('event: response.completed'))
          return { ok: false, diff: `Codex limit ${limit ?? 'omitted'}: expected completion, got HTTP ${res.status}` };
      }
      // Remove the cap for the same redeemed seat. Even the pinned Terra model now reserves $0.32768.
      policy.llmKeys['openrouter-relay']!.surfaces.openai!.maxOutputTokens = 65536;
      const uncapped = await turn(65536);
      ctx.recorder.event('class.control', { status: uncapped.status });
      if (uncapped.status !== 402) return { ok: false, diff: 'Expected HTTP 402 without the class cap' };
      return { ok: true };
    } finally { store.close(); }
  },
}];
