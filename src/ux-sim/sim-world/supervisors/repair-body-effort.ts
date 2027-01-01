// OUR-REPAIR-BODY-EFFORT — how hard GLM is asked to think, read from the request that leaves the machine, on both roads
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { _resetKeyCacheForTests } from '../../../config.js';
import { catalogRouteModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { getProviderForConfigAsync } from '../../../llm.js';
import type { UserConfig } from '../../../user-config/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const BODY_ENV = ['ELANOUS_RUN_CONTEXT', 'ELANOUS_PARENT_WORKER_ID', 'ELANOUS_LOOP_NAME'] as const;
const ENV = [...BODY_ENV, 'ELANOUS_LLM_MODE', 'HOME', 'ZAI_API_KEY', 'OPENROUTER_API_KEY', 'ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'ELANOUS_KEY_CACHE_DIR'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OUR-REPAIR-BODY-EFFORT',
  title: 'a repair body of ours asks the newest GLM for high effort on the plan and on OpenRouter · a chosen effort wins · the older GLM and everybody else are asked as before',
  async run(ctx) {
    const saved = Object.fromEntries(ENV.map(k => [k, process.env[k]] as const));
    const prevFetch = globalThis.fetch;
    const home = join(ctx.universeRoot, 'home'); mkdirSync(home, { recursive: true });
    Object.assign(process.env, { ELANOUS_LLM_MODE: 'real', HOME: home, ELANOUS_STATE_DIR: join(ctx.universeRoot, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit', ZAI_API_KEY: 'sim-key', OPENROUTER_API_KEY: 'sim-key',
      ELANOUS_KEY_CACHE_DIR: join(home, '.cache') }); // never the machine's own keys: the key files do not follow HOME
    _resetKeyCacheForTests();
    /** one turn as this process: what the request said about effort (`-` = nothing, the model's own default) */
    const asked = async (body: Partial<Record<typeof BODY_ENV[number], string>>, provider: string, model: string, chosen?: string): Promise<string> => {
      for (const k of BODY_ENV) delete process.env[k];
      Object.assign(process.env, body);
      let said = 'no request';
      globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        const sent = init?.body ? JSON.parse(String(init.body)) as { model?: string; reasoning_effort?: string; reasoning?: { effort?: string } } : {};
        if (sent.model) said = `${sent.model} ${sent.reasoning_effort ?? sent.reasoning?.effort ?? '-'}`;
        return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      }) as typeof fetch;
      const p = await getProviderForConfigAsync({ llm: { provider, model, ...(chosen ? { reasoningLevel: chosen } : {}) } } as UserConfig);
      for await (const _ of p.streamChat!([{ role: 'user', content: 'mend it' }] as never, {})) { /* read to the end */ }
      return said;
    };
    const child = { ELANOUS_RUN_CONTEXT: 'self-build' }; const fleet = { ELANOUS_PARENT_WORKER_ID: 'capsule:sim-1' };
    const plan = catalogRouteModelId('glm'); const paid = catalogRouteModelId('or-glm');
    const older = catalogRouteModelId('glm-5-3'); const olderPaid = catalogRouteModelId('or-glm-5-3');
    try {
      const got = {
        child: await asked(child, 'glm', plan), fleet: await asked(fleet, 'glm', plan), fleetPaid: await asked(fleet, 'openrouter', paid),
        chosen: await asked(child, 'glm', plan, 'low'), chosenPaid: await asked(child, 'openrouter', paid, 'low'),
        older: await asked(fleet, 'glm', older), olderPaid: await asked(child, 'openrouter', olderPaid),
        person: await asked({}, 'glm', plan), personPaid: await asked({}, 'openrouter', paid),
      };
      const want = {
        child: `${plan} high`, fleet: `${plan} high`, fleetPaid: `${paid} high`, chosen: `${plan} low`, chosenPaid: `${paid} low`,
        older: `${older} -`, olderPaid: `${olderPaid} -`, person: `${plan} -`, personPaid: `${paid} -`,
      };
      ctx.recorder.event('repair-body-effort', got);
      return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : simWorldFailure(`wanted ${JSON.stringify(want)}, got ${JSON.stringify(got)}`, 'another effort was asked');
    } finally {
      globalThis.fetch = prevFetch;
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
      _resetKeyCacheForTests();
    }
  },
}];
