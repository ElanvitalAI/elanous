import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSimWorldExpectTable } from '../expect-load.js';
import { simWorldScenarios as fleetScenes } from '../fleet/child-harness-eln-model-argv.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as restartScenes } from './child-harness-eln-model-argv-4.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CHILD-HARNESS-ELN-MODEL-ARGV-3-PROOF',
  title: 'Record the fleet model handoff expectation alongside spawn, refusal and restart evidence',
  async run(ctx) {
    const fleet = fleetScenes.find(scene => scene.id === 'CHILD-HARNESS-ELN-MODEL-ARGV');
    const restart = restartScenes.find(scene => scene.id === 'GOAL-CHILD-HARNESS-ELN-MODEL-ARGV-4-PROOF');
    if (!fleet || !restart) return simWorldFailure('Missing model handoff or restart scene');

    const key = `fleet/${fleet.id}`;
    const table = readSimWorldExpectTable(fileURLToPath(new URL('../../worlds/sim-world-expect.json', import.meta.url)));
    const expected = table.entries[key];
    if (expected?.expect !== 'green') return simWorldFailure(`Missing green expectation for ${key}`);

    // Share the proof recorder, but keep the two scenes' worktrees and registries separate.
    const outcome = await fleet.run({ ...ctx, world: 'fleet', scenarioId: fleet.id, universeRoot: join(ctx.universeRoot, 'fleet') });
    ctx.recorder.event('fleet.model-argv.evidence', {
      key, expected: expected.expect, reason: expected.reason, actual: outcome.ok ? 'pass' : 'fail',
    });
    if (!outcome.ok) return outcome;
    return restart.run({ ...ctx, scenarioId: restart.id, universeRoot: join(ctx.universeRoot, 'restart') });
  },
}];
