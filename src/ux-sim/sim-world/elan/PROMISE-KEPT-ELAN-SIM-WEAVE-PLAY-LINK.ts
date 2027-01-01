import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { playWeave } from '../../../graph-v2/play/play.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const graph = readFileSync(join(import.meta.dir, '../../../../graphs/elan-sim-weave-play-link.yaml'), 'utf8');
const assumptions = {
  apiVersion: 'elanous.dev/simkit-assumptions/v1' as const,
  graph: 'elan-sim-weave-play-link',
  default: 'shared',
  sets: [{ name: 'shared', seed: 1, clock: '2026-12-27T00:00:00Z', llm: 'stub' as const, trigger: { ask: 'preview one Elan node' } }],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-ELAN-SIM-WEAVE-PLAY-LINK',
  title: 'Weave Play produces one Elan simulation receipt without executing the node',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'promise-kept-weave-play');
    mkdirSync(root, { recursive: true });
    for (const seed of [1, 2, 3]) {
      const result = await playWeave({ yaml: graph, root: join(root, `seed-${seed}`), setOverride: { ...assumptions.sets[0]!, seed } });
      if (!result.ok) return simWorldFailure(`Expected seed ${seed} to finish; observed ${result.error}`);
      const receipts = result.play.outputs.filter(output => output.contract === 'handler:elan-unit');
      if (result.play.status !== 'done' || receipts.length !== 1 || result.detail.calls.filter(call => call.key === 'elan-unit').length !== 1) {
        return simWorldFailure(`Expected one Elan receipt for seed ${seed}; observed ${JSON.stringify(result.detail)}`);
      }
    }
    const defaults = await playWeave({ yaml: graph, root: join(root, 'default'), stored: assumptions });
    if (!defaults.ok || defaults.play.outputs.filter(output => output.contract === 'handler:elan-unit').length !== 1) {
      return simWorldFailure(`Expected the default assumption set to produce one receipt; observed ${defaults.ok ? JSON.stringify(defaults.detail) : defaults.error}`);
    }
    ctx.recorder.event('elan-sim-weave-play-link', { seeds: 3, receipts: 1, defaultSet: 'shared' });
    return { ok: true };
  },
}];
