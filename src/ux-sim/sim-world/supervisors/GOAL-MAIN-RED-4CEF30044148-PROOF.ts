import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkPluginOnlyRatchet, compareInventory, scanCoreFeatureIdentifiers, type PluginOnlyBaseline } from '../../../../scripts/plugin-only-ratchet.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const file = 'src/ux-sim/sim-world/land/direct-land-identity.ts';
const historical = '4cef30044148062a2c72e41ae93670c4ed16bbc8';
const violation = 'core-feature-hardcode-added:src/ux-sim/sim-world/land/direct-land-identity.ts:comparison:n.node_id:batch-receipt';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-RED-4CEF30044148-PROOF',
  title: 'Plugin-only ratchet detects the historical direct-land identity regression',
  async run(ctx) {
    const current = checkPluginOnlyRatchet(root);
    ctx.recorder.event('ratchet.current', { violations: current });
    if (current.length) return simWorldFailure(`Current ratchet failed: ${JSON.stringify(current)}`);

    // Read the original source, not an invented test answer. Missing history fails closed.
    const oldSource = execFileSync('git', ['show', `${historical}:${file}`], { cwd: root, encoding: 'utf8' });
    const currentSource = readFileSync(resolve(root, file), 'utf8');
    const oldEntries = scanCoreFeatureIdentifiers(oldSource, file);
    const currentEntries = scanCoreFeatureIdentifiers(currentSource, file);
    const baseline = JSON.parse(readFileSync(resolve(root, 'scripts/plugin-only-ratchet-baseline.json'), 'utf8')) as PluginOnlyBaseline;
    const oldViolations = compareInventory({ pluginCodeFiles: [], coreFeatureIdentifiers: oldEntries }, baseline);
    const currentViolations = compareInventory({ pluginCodeFiles: [], coreFeatureIdentifiers: currentEntries }, baseline);
    ctx.recorder.event('ratchet.historical-source', { oldViolations, currentViolations });
    if (!oldViolations.includes(violation) || currentViolations.includes(violation)) {
      return simWorldFailure(`Historical source comparison failed: ${JSON.stringify({ oldViolations, currentViolations })}`);
    }
    return { ok: true };
  },
}];
