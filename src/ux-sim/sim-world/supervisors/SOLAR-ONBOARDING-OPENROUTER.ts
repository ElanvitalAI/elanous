import { join } from 'node:path';
import { runFirstRun } from '../../../onboarding/first-run.js';
import { OPENROUTER_MODEL_PICKS, promptOpenRouterModel, SOLAR_DEMO_CHAT_MODEL } from '../../../onboarding/openrouter-model-picker.js';
import { buildUserConfig, resolveRoleLlm } from '../../../user-config.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SOLAR-ONBOARDING-OPENROUTER',
  title: 'Single-key Solar Pro onboarding and explicit role preservation',
  async run(ctx) {
    const solar = OPENROUTER_MODEL_PICKS.find(pick => pick.model === SOLAR_DEMO_CHAT_MODEL)!;
    const other = OPENROUTER_MODEL_PICKS.find(pick => pick.family !== solar.family)!;
    for (const pick of [solar, other]) {
      const path = join(ctx.universeRoot, pick.family + '.json');
      const config = buildUserConfig(path);
      if (pick === other) config.roleLlm = { implement: { provider: 'openrouter', model: solar.model } };
      const secrets = new Map<string, string>();
      let prompts = 0;
      const result = await runFirstRun({
        path, config, env: {}, isTTY: true, print: () => {},
        detectProviders: async () => [], signInWithSubscription: async () => false,
        chooseProvider: async () => 'openrouter',
        promptSecret: async () => ++prompts === 1 ? 'sim-private-key' : undefined,
        getSecretAsync: async id => secrets.get(id),
        setSecretAsync: async (id, value) => { secrets.set(id, value); },
        probeKey: async () => ({ success: true, durationMs: 0, model: pick.model }),
        chooseOpenRouterModel: () => promptOpenRouterModel(
          async () => String(OPENROUTER_MODEL_PICKS.indexOf(pick) + 1), () => {}),
      });
      const saved = buildUserConfig(path);
      const implement = resolveRoleLlm('implement', { config: saved });
      ctx.recorder.event('onboarding.checked', { prompts, outcome: result.outcome, model: saved.llm.model, implement: implement.model });
      if (result.outcome !== 'ready' || prompts !== 1 || saved.llm.model !== pick.model
        || implement.provider !== 'openrouter' || implement.model !== solar.model) {
        return { ok: false, diff: 'Unexpected prompt count, chat model or implementation role' };
      }
    }
    return { ok: true };
  },
}];
