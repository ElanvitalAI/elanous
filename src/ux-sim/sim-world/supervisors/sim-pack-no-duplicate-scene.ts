import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { lintSimPackOwners } from '../pack-loader.js';
import { buildExpectShardDocument } from '../shard-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SIM-PACK-NO-DUPLICATE-SCENE-PROOF',
  title: 'A changed scene has one pack owner after a move',
  async run({ universeRoot, recorder }) {
    const root = join(universeRoot, 'src/ux-sim/worlds');
    const write = (file: string, data: unknown) => {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(data));
      return file;
    };
    const id = 'SHARED';
    const row = { id, module: 'src/ux-sim/sim-world/ops/example.ts' };
    const ops = (present: boolean) => write(join(root, 'sim-world-ops.yaml'),
      { schema: 1, world: 'ops', scenarios: present ? [row] : [] });
    const original = ops(true);
    const before = lintSimPackOwners(root);
    const supervisors = write(join(root, 'packs/supervisors/example.yaml'),
      { schema: 1, world: 'supervisors', scenarios: [row] });
    const duplicate = lintSimPackOwners(root, new Set([supervisors]));
    const moved = lintSimPackOwners(root, new Set([ops(false), supervisors]));

    const implicit = write(join(root, 'expect/supervisors/implicit.json'), buildExpectShardDocument({
      world: 'supervisors', id: 'IMPLICIT', expect: 'green', reason: 'auto-discovered fixture', greenSince: 'fixture',
    }));
    const judge = write(join(root, 'packs/judge/example.yaml'),
      { schema: 1, world: 'judge', scenarios: [{ ...row, id: 'IMPLICIT' }] });
    const unpaired = lintSimPackOwners(root, new Set([judge]));
    const module = write(join(universeRoot, 'src/ux-sim/sim-world/supervisors/implicit.ts'), {});
    const auto = lintSimPackOwners(root, new Set([module]));
    const names = (errors: string[], ...parts: string[]) => errors.some(error => parts.every(part => error.includes(part)));
    const checks = {
      clean: !before.length, duplicate: names(duplicate, id, original, supervisors), moved: !moved.length,
      unpaired: !unpaired.length, auto: names(auto, 'IMPLICIT', implicit, judge),
    };
    recorder.event('sim-pack.ownership', checks);
    return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, diff: JSON.stringify(checks) };
  },
}];
