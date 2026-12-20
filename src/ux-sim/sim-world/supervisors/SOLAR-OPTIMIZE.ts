import { readFileSync } from 'node:fs';
import { OPENROUTER_API_URL } from '../../../config.js';
import { getProviderForConfig } from '../../../llm.js';
import { getCatalog } from '../../../registry/loader.js';
import { getUserConfig } from '../../../user-config.js';
import { OverloadFailoverError } from '../../../session-runtime/retry-api.js';
import { OVERLOAD_FAILOVER_STREAK } from '../../../session-runtime/retry-policy.js';
import { withRealProviderFakeFetchDevice } from '../../fake-fetch.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const { fixture } = Bun.YAML.parse(readFileSync(new URL('../../worlds/packs/supervisors/SOLAR-OPTIMIZE.yaml', import.meta.url), 'utf8')) as {
  fixture: { pro: string; control: string; overload: number; remainingFallbacks: number };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SOLAR-OPTIMIZE',
  title: 'Solar Pro overload failover and Mini wire isolation',
  async run(ctx) {
    const spec = getCatalog().models.get(fixture.pro)!;
    const config = getUserConfig();
    const messages = [{ role: 'user' as const, content: '서울 날씨를 조회해 주세요.' }];
    const tools = [{ name: 'weather', description: '날씨 조회', parameters: { type: 'object', properties: {} } }];
    const options = { tools, maxTokens: spec.contextSize, remainingFallbacks: fixture.remainingFallbacks };
    return withRealProviderFakeFetchDevice<SimWorldScenarioOutcome>([{
      method: 'POST', url: OPENROUTER_API_URL,
      response: request => JSON.parse(request.body!).model === fixture.control.replace(/^openrouter\//, '')
        ? new Response('data: {"choices":[{"delta":{"content":"서울"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
        : new Response('overloaded', { status: fixture.overload }),
    }], async device => {
      const provider = getProviderForConfig({ ...config, llm: { ...config.llm, provider: 'openrouter', model: fixture.pro, apiKey: 'simulation-only', reasoningLevel: undefined } });
      for await (const _ of provider.streamChat!(messages, { ...options, model: fixture.control })) {}
      const [control] = device.calls().map(call => JSON.parse(call.body!));
      if ('max_tokens' in control || 'max_completion_tokens' in control || 'reasoning' in control ||
          control.tools?.at(0)?.function?.name !== tools.at(0)?.name) {
        return { ok: false, diff: 'Solar Mini tool request changed' };
      }
      const start = device.calls().length;
      try {
        for await (const _ of provider.streamChat!(messages, options)) {}
        return { ok: false, diff: 'overload did not surface' };
      } catch (error) {
        if (!(error instanceof OverloadFailoverError)) throw error;
      }
      const attempts = device.calls().slice(start);
      ctx.recorder.event('solar-failover', { attempts: attempts.length, limit: OVERLOAD_FAILOVER_STREAK });
      return attempts.length === OVERLOAD_FAILOVER_STREAK && attempts.every(call => JSON.parse(call.body!).max_tokens === spec.outputMaxTokens)
        ? { ok: true } : { ok: false, diff: 'unexpected Solar Pro retry count or output budget' };
    });
  },
}];
