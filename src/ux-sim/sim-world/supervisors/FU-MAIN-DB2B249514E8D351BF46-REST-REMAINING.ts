import { runCoreTurn } from '../../../core-turn/run-core-turn.js';
import { GLM_MODEL } from '../../../kit/resource-facts/glm-model.js';
import { catalogRouteModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { PROVIDERS, type LLMProvider } from '../../../llm.js';
import { setUserConfigOverlay } from '../../../user-config.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldFailure } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-DB2B249514E8D351BF46-REST-REMAINING',
  title: 'A plan-limited subscription and silent OpenRouter model deliver one fallback answer',
  async run(ctx) {
    const previousRouter = PROVIDERS.openrouter;
    const previousPaid = process.env.ELANOUS_PAID_FALLBACK;
    const fallbackModel = catalogRouteModelId('or-luna');
    const models: string[] = [];
    const visible: string[] = [];
    let subscriptionCalls = 0;
    const glm: LLMProvider = {
      name: 'glm', defaultModel: GLM_MODEL, available: () => true,
      async *chat() { yield 'unused'; },
      async *streamChat() {
        subscriptionCalls++;
        throw Object.assign(new Error('429 {"error":{"code":"1308","message":"Usage limit reached for 5 hour"}}'), { status: 429 });
      },
    };
    const router: LLMProvider = {
      name: 'openrouter', defaultModel: `z-ai/${GLM_MODEL}`, available: () => true,
      async *chat() { yield 'unused'; },
      async *streamChat(_messages, opts) {
        const model = String(opts?.model);
        models.push(model);
        if (model === `z-ai/${GLM_MODEL}`) {
          for (let i = 0; i < 1000 && !opts?.signal?.aborted; i++) {
            await new Promise(resolve => setTimeout(resolve, 5));
            yield { type: 'reasoning', kind: 'inline_delta', delta: '…' };
          }
          return;
        }
        if (model !== fallbackModel) throw new Error(`Unexpected model: ${model}`);
        yield { type: 'text', delta: 'One fallback answer.' };
      },
    };
    try {
      PROVIDERS.openrouter = router;
      process.env.ELANOUS_PAID_FALLBACK = '1';
      setUserConfigOverlay(config => ({ ...config, llm: { ...config.llm, provider: 'auto', fallbackChain: ['openrouter'], turnNoProgressMs: 80, openrouter: { ...config.llm.openrouter, fallbackModel: `openrouter/${fallbackModel}` } } }));
      const result = await runCoreTurn({
        sessionId: 'sim-openrouter-fallback', messages: [{ role: 'user', content: 'Answer once.' }],
        tools: [{ name: 'probe', description: 'probe', parameters: { type: 'object', properties: {} } }],
        dispatchTool: async () => ({ ok: true }), signal: new AbortController().signal, initialProvider: glm,
        callbacks: { onText: delta => visible.push(delta) },
      }, { stallSeat: 'QSEAT', stallMailer: async () => {} });
      const observed = { subscriptionCalls, models, text: result.finalText, stopReason: result.stopReason, visible: visible.join('') };
      ctx.recorder.event('fallback-result', observed);
      if (subscriptionCalls !== 1 || JSON.stringify(models) !== JSON.stringify([`z-ai/${GLM_MODEL}`, fallbackModel]) || result.finalText !== 'One fallback answer.' || result.stopReason !== 'end_turn' || visible.join('') !== 'One fallback answer.') {
        return simWorldFailure(JSON.stringify(observed), 'Expected one subscription attempt, two ordered router models, and exactly one visible answer');
      }
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error), 'Expected fallback to complete without error');
    } finally {
      PROVIDERS.openrouter = previousRouter;
      setUserConfigOverlay(null);
      if (previousPaid === undefined) delete process.env.ELANOUS_PAID_FALLBACK;
      else process.env.ELANOUS_PAID_FALLBACK = previousPaid;
    }
  },
}];
