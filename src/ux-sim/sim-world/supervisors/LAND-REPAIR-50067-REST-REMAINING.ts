import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { resolveDupScenes } from '../pack-dup-resolve.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-50067-REST-REMAINING',
  title: 'A changed duplicate registration is detected and clears when removed',
  async run({ universeRoot, recorder }) {
    const root = join(universeRoot, 'src/ux-sim/worlds');
    const write = (path: string, value: unknown) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(value));
      return path;
    };
    const row = { id: 'SYNTHETIC-SHARED', module: 'src/ux-sim/sim-world/ops/example.ts' };
    write(join(root, 'sim-world-ops.yaml'), { schema: 1, world: 'ops', scenarios: [row] });
    const changed = join(root, 'packs/supervisors/fixture.yaml');
    write(changed, { schema: 1, world: 'supervisors', scenarios: [row] });
    const duplicate = resolveDupScenes(root, new Set([changed]));
    write(changed, { schema: 1, world: 'supervisors', scenarios: [{ id: 'SYNTHETIC-OTHER', module: row.module }] });
    const repaired = resolveDupScenes(root, new Set([changed]));
    const checks = { duplicate: duplicate.length === 1 && duplicate[0]?.id === 'SYNTHETIC-SHARED' && duplicate[0]?.verdict === 'drop-registration', repaired: repaired.length === 0 };
    recorder.event('duplicate-registration', checks);
    return checks.duplicate && checks.repaired ? { ok: true } : { ok: false, diff: JSON.stringify(checks) };
  },
}];
