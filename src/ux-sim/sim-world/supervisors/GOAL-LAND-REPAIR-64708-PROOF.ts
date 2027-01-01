import { strict as assert } from 'node:assert';
import { selectEnhanceLlm } from '../../../prompt-enhance/enhance.js';
import { getUserConfig, resolveRoleLlm } from '../../../user-config.js';
import { simWorldScenarios as authoringScenarios } from './say-never-asks-for-an-unnamed-model.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64708-PROOF',
  title: 'Authoring and role resolution use the configured local model',
  async run(ctx) {
    const config = {
      ...getUserConfig(),
      llm: { provider: 'local' as const, model: 'customer-albatross' },
      roleLlm: {}, roleModels: {}, roleModelTiers: {},
    };
    const env = { NODE_ENV: 'test' as const };
    const role = resolveRoleLlm('planning', { config, overrides: {}, env });
    const author = selectEnhanceLlm({ config }, env);
    const explicit = selectEnhanceLlm({ config, model: 'explicit-choice' }, env);
    assert.equal(role.model, 'local:customer-albatross');
    assert.equal(role.provider, 'local');
    assert.equal(author.model, 'local:customer-albatross');
    assert.equal(explicit.model, 'explicit-choice');
    const authoring = await authoringScenarios[0]!.run(ctx);
    if (!authoring.ok) return authoring;
    ctx.recorder.event('local-model-selection', { role: role.model, author: author.model, explicit: explicit.model });
    return { ok: true };
  },
}];
