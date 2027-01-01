import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkPluginOnlyRatchet, compareInventory, scanCoreFeatureIdentifiers, type PluginOnlyBaseline } from '../../../../scripts/plugin-only-ratchet.js';
import { simWorldScenarios as appScenarios } from '../nexus/appw-question-card-four.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const file = 'src/ux-sim/sim-world/nexus/appw-question-card-four.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63197-PROOF',
  title: 'App planning scene uses the graph entry without a frozen identifier',
  async run(ctx) {
    try {
      const violations = checkPluginOnlyRatchet(root);
      if (violations.length) return simWorldFailure(`Plugin-only ratchet: ${JSON.stringify(violations)}`);
      const result = await appScenarios[0]!.run(ctx);
      if (!result.ok) return result;
      const source = readFileSync(resolve(root, file), 'utf8');
      const needle = 'n.nodeId === entry';
      if (!source.includes(needle)) return simWorldFailure('Entry lookup missing; mutation was not applied');
      const historical = source.replace(needle, "n.nodeId === 'assumptions'");
      const baseline = JSON.parse(readFileSync(resolve(root, 'scripts/plugin-only-ratchet-baseline.json'), 'utf8')) as PluginOnlyBaseline;
      const oldViolations = compareInventory({ pluginCodeFiles: [], coreFeatureIdentifiers: scanCoreFeatureIdentifiers(historical, file) }, baseline);
      const expected = 'core-feature-hardcode-added:src/ux-sim/sim-world/nexus/appw-question-card-four.ts:comparison:n.nodeId:assumptions';
      if (!oldViolations.includes(expected)) return simWorldFailure(`Historical mutation was not caught: ${JSON.stringify(oldViolations)}`);
      ctx.recorder.event('app-planning-ratchet', { violations, oldViolations });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error)); }
  },
}];
