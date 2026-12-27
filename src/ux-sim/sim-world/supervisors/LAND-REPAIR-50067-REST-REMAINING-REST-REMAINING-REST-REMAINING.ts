import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { formatDupResolution, resolveDupScenes } from '../pack-dup-resolve.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as previous } from './LAND-REPAIR-50067-REST-REMAINING-REST-REMAINING.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-50067-REST-REMAINING-REST-REMAINING-REST-REMAINING',
  title: 'Detect and repair a duplicate registration while retaining the earlier proof',
  async run(ctx) {
    const prior = await previous[0]!.run(ctx);
    if (!prior.ok) return prior;
    const root = join(ctx.universeRoot, 'last-remaining-worlds');
    const write = (path: string, value: unknown) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(value));
    };
    const changed = join(root, 'packs/supervisors/fixture.yaml');
    write(join(root, 'sim-world-ops.yaml'), { schema: 1, world: 'ops', scenarios: [{ id: 'SHARED', module: 'src/ux-sim/sim-world/ops/a.ts' }] });
    const register = (id: string) => write(changed, { schema: 1, world: 'supervisors', scenarios: [{ id, module: 'src/ux-sim/sim-world/supervisors/b.ts' }] });
    register('SHARED');
    const duplicate = resolveDupScenes(root, new Set([changed]));
    register('DISTINCT');
    const repaired = resolveDupScenes(root, new Set([changed]));
    const checks = { detected: duplicate.length === 1 && duplicate[0]?.id === 'SHARED' && formatDupResolution(duplicate[0]).includes('rename:'), repaired: repaired.length === 0 };
    ctx.recorder.event('duplicate-registration-last-remaining', checks);
    return checks.detected && checks.repaired ? { ok: true } : { ok: false, diff: JSON.stringify(checks) };
  },
}];
