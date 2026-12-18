// Done-when: at least three fleet seeds cover model-env propagation and provider rejection.
import { readFileSync } from 'node:fs';
import { loadModelArgvSeeds, runModelArgvSeeds } from '../fleet/child-harness-eln-model-argv.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-HARNESS-ELN-MODEL-ARGV-2',
  title: 'Fleet pack covers model environment propagation and provider rejection',
  async run(ctx) {
    const file = new URL('../../worlds/packs/fleet/child-harness-eln-model-argv.yaml', import.meta.url);
    const { seeds } = Bun.YAML.parse(readFileSync(file, 'utf8')) as { seeds: number[] };
    const cases = loadModelArgvSeeds();
    ctx.recorder.event('fleet.model-argv-pack', { seeds, cases });
    if (!Array.isArray(seeds) || new Set(seeds.filter(Number.isSafeInteger)).size < 3) {
      return simWorldFailure('Expected at least three distinct numeric fleet seeds');
    }

    // Pin the pack's oracles before the fleet runner compares them with real spawn and HTTP observations.
    const [alpha, beta, edge] = cases;
    if (alpha?.model !== 'test-model-alpha' || alpha.expectedEnv !== 'test-model-alpha'
      || beta?.model !== 'test-model-beta' || beta.expectedEnv !== 'test-model-beta') {
      return simWorldFailure('Expected alpha and beta model environment cases');
    }
    if (edge?.model !== 'synthetic-unknown-model' || edge.expectedEnv !== 'synthetic-unknown-model'
      || edge.expectedStatus !== 400 || edge.expectedRefusal !== 'provider rejected unknown model') {
      return simWorldFailure('Expected a spawned unknown model rejected by the provider with HTTP 400');
    }
    return runModelArgvSeeds(ctx, cases);
  },
}];
