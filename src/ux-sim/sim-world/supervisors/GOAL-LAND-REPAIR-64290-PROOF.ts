import { resolve } from 'node:path';
import { checkPluginOnlyRatchet } from '../../../../scripts/plugin-only-ratchet.js';
import { simWorldScenarios as appScenarios } from '../nexus/appw-docs-write-set.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64290-PROOF',
  title: 'Planning documents and the plugin-only ratchet both pass',
  async run(ctx) {
    const violations = checkPluginOnlyRatchet(resolve(import.meta.dir, '../../../..'));
    if (violations.length) return simWorldFailure(`Plugin-only ratchet: ${JSON.stringify(violations)}`);
    return appScenarios[0]!.run(ctx);
  },
}];
