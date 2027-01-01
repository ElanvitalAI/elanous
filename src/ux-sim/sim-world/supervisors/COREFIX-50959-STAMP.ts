import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePass, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { acquireMutex, harvestPaths, parseHarvestRoutePolicy, readEnvelope } from '../../../kit/fleet-harvest-route/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50959-STAMP',
  title: 'Harvest ready stamp survives mutex contention',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'harvest-retry-'));
    try {
      const policy = parseHarvestRoutePolicy(Bun.YAML.parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/fleet-harvest-route.yaml'), 'utf8')));
      const paths = harvestPaths(dir, policy);
      const now = 1_798_000_000_000;
      const head = 'a'.repeat(40);
      const pr = 102;
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: { [pr]: { pr, state: 'pass', head, cell: null, at: new Date(now).toISOString() } } }));
      let draft = true;
      let release: (() => void) | null = null;
      const ports = {
        prView: () => ({ state: 'OPEN', isDraft: draft, head }),
        prReady: () => { draft = false; release = acquireMutex(join(paths.claims, `${pr}.lk`), now, policy); return true; },
      } as unknown as ConductorPorts;
      const deps = { dir, now: new Date(now), runId: 'sim-retry', policy: loadFleetConductorPolicy(), ports, harvestRoute: { paths, policy } };
      await nodePass(deps);
      const firstState = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')).pregates[pr].state;
      if (release) (release as () => void)();
      await nodePass({ ...deps, now: new Date(now + 1000) });
      const env = readEnvelope(paths, pr);
      const lastState = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')).pregates[pr].state;
      const failures: string[] = [];
      if (firstState !== 'pass') failures.push(`stamp retry: expected pass after busy, observed ${firstState}`);
      if (env?.head !== head || !env.readiedAt || lastState !== 'handled') failures.push(`next tick: expected same-head readiedAt and handled, observed head=${env?.head} readiedAt=${env?.readiedAt} state=${lastState}`);
      return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
