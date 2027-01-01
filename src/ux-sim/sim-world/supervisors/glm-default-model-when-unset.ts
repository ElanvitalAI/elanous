// GLM-DEFAULT-MODEL-WHEN-UNSET — llm.provider=glm with unset model resolves Z.AI default and answers one turn
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { _resetKeyCacheForTests } from '../../../config.js';
import { catalogRouteModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { decideProviderForConfig, getProviderForConfig, getProviderForConfigAsync } from '../../../llm.js';
import type { UserConfig } from '../../../user-config/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SCENE = 'GLM-DEFAULT-MODEL-WHEN-UNSET';
const EXPECTED_DEFAULT_MODEL = catalogRouteModelId('glm');
const EXPECTED_ZAI_URL = 'https://api.z.ai/api/coding/paas/v4/chat/completions';
const KEPT_BY_CHOICE = catalogRouteModelId('glm-5-3');
const EXPECTED_REPLY = 'glm-one-turn-ok';

function makeGlmConfig(model?: string): UserConfig {
  return {
    llm: {
      provider: 'glm',
      ...(model !== undefined ? { model } : {}),
    },
  } as UserConfig;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: SCENE,
    title: 'llm.provider=glm with unset model resolves Z.AI default and answers one turn',
    async run(ctx) {
      const prevEnv = {
        ELANOUS_LLM_MODE: process.env.ELANOUS_LLM_MODE,
        HOME: process.env.HOME,
        ZAI_API_KEY: process.env.ZAI_API_KEY,
        GLM_MODEL: process.env.GLM_MODEL,
        OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
      };
      const prevFetch = globalThis.fetch;

      const simHome = join(ctx.universeRoot, 'home');
      mkdirSync(simHome, { recursive: true });
      process.env.ELANOUS_LLM_MODE = 'real';
      process.env.HOME = simHome;
      delete process.env.ZAI_API_KEY;
      delete process.env.GLM_MODEL;
      delete process.env.OPENROUTER_API_KEY;
      _resetKeyCacheForTests();

      try {
        const cfg = makeGlmConfig();

        // 1. Without API key: decideProviderForConfig resolves default model without throwing "unknown provider: glm",
        //    and getProviderForConfig / getProviderForConfigAsync fail with missing-credential (never unknown-provider).
        const noKeyDecision = decideProviderForConfig(cfg);
        ctx.recorder.event('glm-default-model.without-key', {
          provider: noKeyDecision.provider,
          model: noKeyDecision.model,
          auth: noKeyDecision.auth,
        });
        if (
          noKeyDecision.provider !== 'glm'
          || noKeyDecision.model !== EXPECTED_DEFAULT_MODEL
          || noKeyDecision.auth !== 'none'
        ) {
          return simWorldFailure(
            `Expected no-key decision {provider:'glm', model:'${EXPECTED_DEFAULT_MODEL}', auth:'none'}, got ${JSON.stringify(noKeyDecision)}`,
            'no-key decision mismatch',
          );
        }

        let noKeySyncError = '';
        try {
          getProviderForConfig(cfg);
        } catch (err) {
          noKeySyncError = err instanceof Error ? err.message : String(err);
        }
        if (!noKeySyncError || /unknown provider/i.test(noKeySyncError) || !/ZAI_API_KEY/i.test(noKeySyncError)) {
          return simWorldFailure(
            `Expected missing ZAI_API_KEY error without key (sync), got: ${JSON.stringify(noKeySyncError)}`,
            'no-key sync error mismatch',
          );
        }

        let noKeyAsyncError = '';
        try {
          await getProviderForConfigAsync(cfg);
        } catch (err) {
          noKeyAsyncError = err instanceof Error ? err.message : String(err);
        }
        if (!noKeyAsyncError || /unknown provider/i.test(noKeyAsyncError) || !/ZAI_API_KEY/i.test(noKeyAsyncError)) {
          return simWorldFailure(
            `Expected missing ZAI_API_KEY error without key (async), got: ${JSON.stringify(noKeyAsyncError)}`,
            'no-key async error mismatch',
          );
        }

        // Edge: empty string model also resolves to default model.
        const emptyModelDecision = decideProviderForConfig(makeGlmConfig(''));
        if (emptyModelDecision.provider !== 'glm' || emptyModelDecision.model !== EXPECTED_DEFAULT_MODEL) {
          return simWorldFailure(
            `Expected empty-string model to resolve to '${EXPECTED_DEFAULT_MODEL}', got ${JSON.stringify(emptyModelDecision)}`,
            'empty-string model mismatch',
          );
        }

        // 2. With API key: resolves default model and completes one-turn chat response via Z.AI coding endpoint.
        process.env.ZAI_API_KEY = 'zai-sim-test-key';
        _resetKeyCacheForTests();

        const withKeyDecision = decideProviderForConfig(cfg);
        if (
          withKeyDecision.provider !== 'glm'
          || withKeyDecision.model !== EXPECTED_DEFAULT_MODEL
          || withKeyDecision.auth !== 'apikey'
        ) {
          return simWorldFailure(
            `Expected with-key decision {provider:'glm', model:'${EXPECTED_DEFAULT_MODEL}', auth:'apikey'}, got ${JSON.stringify(withKeyDecision)}`,
            'with-key decision mismatch',
          );
        }

        const requests: Array<{ url: string; auth: string | null; model: unknown }> = [];
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          const headers = new Headers(init?.headers);
          const body = init?.body ? JSON.parse(String(init.body)) as { model?: unknown } : {};
          requests.push({ url, auth: headers.get('authorization'), model: body.model });
          return new Response(
            `data: {"choices":[{"delta":{"content":"${EXPECTED_REPLY}"}}]}\n\ndata: [DONE]\n\n`,
            { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
          );
        }) as typeof fetch;

        const provider = await getProviderForConfigAsync(cfg);
        if (provider.name !== 'glm' || provider.defaultModel !== EXPECTED_DEFAULT_MODEL) {
          return simWorldFailure(
            `Expected provider {name:'glm', defaultModel:'${EXPECTED_DEFAULT_MODEL}'}, got {name:'${provider.name}', defaultModel:'${provider.defaultModel}'}`,
            'provider metadata mismatch',
          );
        }

        const chunks: string[] = [];
        for await (const chunk of provider.chat([{ role: 'user', content: 'hello' }])) {
          chunks.push(chunk);
        }
        const reply = chunks.join('');
        ctx.recorder.event('glm-default-model.with-key', {
          provider: provider.name,
          model: provider.defaultModel,
          reply,
          requestCount: requests.length,
          requestUrl: requests[0]?.url ?? null,
          requestModel: requests[0]?.model ?? null,
        });
        ctx.recorder.event('simkit.metric', {
          turnsCompleted: 1,
          requestsSent: requests.length,
        });

        if (reply !== EXPECTED_REPLY) {
          return simWorldFailure(
            `Expected reply '${EXPECTED_REPLY}', got ${JSON.stringify(reply)}`,
            'reply mismatch',
          );
        }
        if (
          requests.length !== 1
          || requests[0]!.url !== EXPECTED_ZAI_URL
          || requests[0]!.auth !== 'Bearer zai-sim-test-key'
          || requests[0]!.model !== EXPECTED_DEFAULT_MODEL
        ) {
          return simWorldFailure(
            `Expected 1 request to ${EXPECTED_ZAI_URL} with model '${EXPECTED_DEFAULT_MODEL}', got ${JSON.stringify(requests)}`,
            'request mismatch',
          );
        }

        return { ok: true };
      } finally {
        globalThis.fetch = prevFetch;
        for (const [k, v] of Object.entries(prevEnv)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
        _resetKeyCacheForTests();
      }
    },
  },
  {
    id: 'GLM-CHOICE-KEPT-PICTURE-SEEN',
    title: 'a saved older GLM stays that model · a picture stays with the default GLM and goes to the light one only from a GLM that cannot see · a full plan pays for the same model, under the same money class',
    async run(ctx) {
      const { makeZaiCodingPlanProvider, ZaiConcurrencyGate, ZAI_OPENROUTER_VISION_FALLBACK_MODEL } = await import('../../../llm/zai-coding-plan.js');
      const { defaultSpendPolicyDoc } = await import('../../../nexus/llm-spend-policy/schema.js');
      const text = [{ role: 'user', content: 'hello' }];
      const picture = [{ role: 'user', content: [{ type: 'image', mediaType: 'image/png', base64: 'iVBORw0KGgo=' }, { type: 'text', text: 'what is it?' }] }];
      let turn = 0;
      const answered = async (saved: string | undefined, messages: unknown, planFull: boolean): Promise<string> => {
        let by = 'nobody';
        const says = (road: string) => ({ name: road, defaultModel: '', available: () => true,
          async *streamChat(_m: unknown, o?: { model?: string }) { by = `${road} ${o?.model}`; yield { type: 'text', delta: 'ok' }; }, async *chat() { /* not used */ } });
        const plan = { ...says('plan'), async *streamChat(m: unknown, o?: { model?: string }) {
          if (planFull) throw Object.assign(new Error('LLM API 429'), { status: 429, bodyText: '{"error":{"code":"1310","message":"Weekly limit exhausted"}}' });
          yield* says('plan').streamChat(m, o);
        } };
        const provider = makeZaiCodingPlanProvider({ provider: 'glm', ...(saved ? { model: saved } : {}), zaiCodingPlan: { overage: 'openrouter' } } as never, {
          key: () => 'sim-key', openRouterKey: () => 'sim-key', ledgerPath: join(ctx.universeRoot, `glm-${turn += 1}.jsonl`),
          gate: new ZaiConcurrencyGate(() => 1), quotaSnapshot: () => null, makeCompat: (() => plan) as never, makeOpenRouter: (() => says('openrouter')) as never,
        });
        for await (const _ of provider.streamChat!(messages as never, {})) { /* read to the end */ }
        return by;
      };
      const got = {
        unset: await answered(undefined, text, false), saved: await answered(KEPT_BY_CHOICE, text, false),
        picture: await answered(undefined, picture, false), pictureOlder: await answered(KEPT_BY_CHOICE, picture, false),
        full: await answered(undefined, text, true), fullOlder: await answered(KEPT_BY_CHOICE, text, true), fullPictureOlder: await answered(KEPT_BY_CHOICE, picture, true),
      };
      const want = {
        unset: `plan ${EXPECTED_DEFAULT_MODEL}`, saved: `plan ${KEPT_BY_CHOICE}`,
        picture: `plan ${EXPECTED_DEFAULT_MODEL}`, pictureOlder: `plan ${catalogRouteModelId('glm-flash')}`,
        full: `openrouter openrouter/z-ai/${EXPECTED_DEFAULT_MODEL}`, fullOlder: `openrouter openrouter/z-ai/${KEPT_BY_CHOICE}`,
        fullPictureOlder: `openrouter ${ZAI_OPENROUTER_VISION_FALLBACK_MODEL}`,
      };
      const paid = defaultSpendPolicyDoc().providers.openrouter;
      const capped = paid?.kind === 'credit' ? { models: paid.models, dailyUsd: paid.spendCap?.dailyUsd } : null;
      ctx.recorder.event('glm-choice', { got, capped });
      if (JSON.stringify(got) !== JSON.stringify(want)) return simWorldFailure(`wanted ${JSON.stringify(want)}, got ${JSON.stringify(got)}`, 'another model answered');
      for (const id of [EXPECTED_DEFAULT_MODEL, KEPT_BY_CHOICE]) if (!capped?.models?.includes(`openrouter/z-ai/${id}`) || !(Number(capped.dailyUsd) > 0)) return simWorldFailure(`${id} has no daily cap: ${JSON.stringify(capped)}`, 'paid model outside the cap');
      return { ok: true };
    },
  },
];
