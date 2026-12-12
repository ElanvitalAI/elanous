import { readdir } from 'node:fs/promises';
import { bodyFactFromYaml, loadFleetPoolPolicy, placeTask } from '../../../worker/fleet-pool.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-FLEET-POOL-0C2BEA',
  title: 'Fleet pool policy modules preserve placement and universe isolation',
  async run(ctx) {
    const policyDir = new URL('../../../../graphs/policies/', import.meta.url);
    const modules = (await readdir(new URL('fleet-pool/', policyDir)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    })).filter((name) => name.endsWith('.yaml')).sort();

    const policy = loadFleetPoolPolicy();
    const universe = `test-${ctx.seed}`;
    const errors: string[] = [];
    const body = bodyFactFromYaml({
      id: 'local', kind: 'in-process', host: 'local', universe,
      ram_total_mb: policy.osReserveMb + policy.bodies['in-process'].rssMb,
    }, 'join[0]', errors);
    const place = (taskUniverse: string) => placeTask({
      env: { taskId: 'synthetic', description: 'sim task', prompt: 'sim', payer: 'test', universe: taskUniverse },
      bodies: [body], loads: new Map(), avoid: new Set(), gate: null, payerLive: 0, policy,
    });
    const local = place(universe);
    const foreign = place('prod');
    const observed = { modules, errors, local: local.kind, foreign: foreign.kind };
    ctx.recorder.event('sup:fleet-pool-policy-split', observed);
    if (modules.length < 2 || errors.length || local.kind !== 'run' || local.body.id !== body.id || foreign.kind !== 'wait') {
      return { ok: false, reason: 'fleet-pool-policy-split', diff: JSON.stringify(observed) };
    }
    return { ok: true };
  },
}];
