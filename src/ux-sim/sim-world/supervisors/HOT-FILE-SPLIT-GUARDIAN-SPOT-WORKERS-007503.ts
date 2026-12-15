import { deepStrictEqual, equal, ok, throws } from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse, stringify } from 'yaml';
import { loadSpotPolicy, parseSpotPolicy, phasePolicy, spotPolicyPath } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-GUARDIAN-SPOT-WORKERS-007503',
  title: 'HQ phase changes use independent phase and fleet policy modules',
  async run(ctx) {
    const source = spotPolicyPath();
    const root = parse(readFileSync(source, 'utf8'));
    ok(Array.isArray(root.modules), 'expected independent spot policy modules');
    const shipped = loadSpotPolicy(source);
    const target = spotPolicyPath(ctx.universeRoot);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, stringify(root));
    const { modules, ...inline } = root;
    const parts = (modules as string[]).map((file: string) => {
      const part = parse(readFileSync(join(dirname(source), file), 'utf8'));
      Object.assign(inline, part);
      const path = join(dirname(target), file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, stringify(part));
      return { path, part };
    });
    const phase = parts.find(({ part }) => part.phases);
    const fleet = parts.find(({ part }) => part.fleet);
    ok(phase && fleet && phase !== fleet);
    const original = parseSpotPolicy(stringify(inline));
    deepStrictEqual(shipped, original);
    deepStrictEqual(loadSpotPolicy(target), original);
    deepStrictEqual(phasePolicy(original, null), phasePolicy(original, 'hq_on_cloud'));

    phase.part.phases.hq_local.min_workers = original.phases.hq_on_cloud.minWorkers;
    fleet.part.fleet.max_workers = original.fleet.maxWorkers + ctx.seed;
    writeFileSync(phase.path, stringify(phase.part));
    writeFileSync(fleet.path, stringify(fleet.part));
    const local = phasePolicy(loadSpotPolicy(target), 'hq_local');
    equal(local.fleet.minWorkers, original.phases.hq_on_cloud.minWorkers);
    equal(local.fleet.maxWorkers, fleet.part.fleet.max_workers);
    deepStrictEqual(local.budget, original.budget);
    writeFileSync(phase.path, stringify({ ...phase.part, fleet: fleet.part.fleet }));
    throws(() => loadSpotPolicy(target), /duplicate section fleet/);
    writeFileSync(phase.path, stringify(root));
    throws(() => loadSpotPolicy(target), /nested modules/);
    return { ok: true };
  },
}];
