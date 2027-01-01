import { resolve } from 'node:path';
import { checkPluginOnlyRatchet } from '../../../../scripts/plugin-only-ratchet.js';
import { checkPluginFirstRatchet } from '../../../../scripts/ratchets/plugin-first-supervisor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64043-PROOF',
  title: 'The repaired pregate ratchets stay green on the merged head',
  engines: ['legacy'],
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    try {
      const pluginOnly = checkPluginOnlyRatchet(root);
      const pluginFirst = checkPluginFirstRatchet(root);
      ctx.recorder.event('land-repair-64043-ratchets', {
        pluginOnlyViolations: pluginOnly.length,
        pluginFirstViolations: pluginFirst.length,
      });
      if (pluginOnly.length || pluginFirst.length) {
        return simWorldFailure([...pluginOnly, ...pluginFirst].join('\n'));
      }
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error));
    }
  },
}];
