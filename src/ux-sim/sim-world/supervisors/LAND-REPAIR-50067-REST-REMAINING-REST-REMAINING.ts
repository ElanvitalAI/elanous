import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { formatDupResolution, resolveDupScenes } from '../pack-dup-resolve.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as previous } from './LAND-REPAIR-50067-REST-REMAINING.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-50067-REST-REMAINING-REST-REMAINING',
  title: 'Detect a changed duplicate and retain the previous repair scene',
  async run(ctx) {
    const prior = await previous[0]!.run(ctx);
    if (!prior.ok) return prior;
    const root = join(ctx.universeRoot, 'remaining-worlds');
    const write = (path: string, value: unknown) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(value));
    };
    const changed = join(root, 'packs/supervisors/fixture.yaml');
    write(join(root, 'sim-world-ops.yaml'), { schema: 1, world: 'ops', scenarios: [{ id: 'SHARED', module: 'src/ux-sim/sim-world/ops/a.ts' }] });
    write(changed, { schema: 1, world: 'supervisors', scenarios: [{ id: 'SHARED', module: 'src/ux-sim/sim-world/supervisors/b.ts' }] });
    const inspect = () => resolveDupScenes(root, new Set([changed]));
    const first = inspect();
    const second = inspect();
    const ok = first.length === 1 && first[0]?.id === 'SHARED' && first[0]?.verdict === 'rename'
      && JSON.stringify(first) === JSON.stringify(second) && formatDupResolution(first[0]).includes('rename:');
    ctx.recorder.event('duplicate-registration-remaining', { ok });
    return ok ? { ok: true } : { ok: false, diff: `Expected one stable rename verdict; observed ${JSON.stringify(first)}` };
  },
}];
