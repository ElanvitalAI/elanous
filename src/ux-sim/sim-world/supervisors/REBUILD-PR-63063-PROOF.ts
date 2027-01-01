// Source PR #63063: guard the existing APPW scene registration and event-rule boundaries.
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios as questions } from '../pwa/appw-question-card-in-chat-rest-c1.js';
import { simWorldScenarios as rules } from '../nexus/RULE-MORE-SETTINGS-ONE-PLACE.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-63063-PROOF',
  title: 'APPW question card registration and event rule settings boundaries',
  async run(ctx) {
    const id = 'APPW-QUESTION-CARD-IN-CHAT-REST-C1';
    const rows = loadSimWorldPack('pwa', SIM_WORLD_PACK_ROOT).scenarios.filter(row => row.id === id);
    const expected = { id, module: 'src/ux-sim/sim-world/pwa/appw-question-card-in-chat-rest-c1.ts' };
    if (JSON.stringify(rows) !== JSON.stringify([expected])) return { ok: false, diff: `APPW scene registration: ${JSON.stringify(rows)}` };
    const question = questions.find(scene => scene.id === id);
    const rule = rules.find(scene => scene.id === 'RULE-MORE-SETTINGS-ONE-PLACE');
    if (!question || !rule) return { ok: false, diff: 'Expected APPW or event rule scene is missing' };
    for (const scene of [question, rule]) {
      const outcome = await scene.run({ ...ctx, scenarioId: scene.id });
      if (!outcome.ok) return { ok: false, reason: scene.id, diff: outcome.diff };
    }
    return { ok: true };
  },
}];
