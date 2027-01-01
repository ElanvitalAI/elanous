import { readdirSync } from 'node:fs';
import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-F6A4366896',
  title: 'Protected host scene path has no case-only alias',
  async run(ctx) {
    const protectedName = 'host-welcomes-on-all-screens.ts';
    const names = readdirSync(import.meta.dir).filter(name => name.toLowerCase() === protectedName.toLowerCase());
    if (names.length !== 1 || names[0] !== protectedName)
      return simWorldFailure('case-only protected module conflict', `Expected only ${protectedName}; observed ${JSON.stringify(names)}`);
    const pack = loadSimWorldPack('supervisors', DEFAULT_SIM_WORLD_PACK_ROOT);
    const rows = pack.scenarios.filter(item => item.id === 'HOST-WELCOMES-ON-ALL-SCREENS');
    if (rows.length !== 1 || rows[0]?.module !== 'src/ux-sim/sim-world/supervisors/host-welcomes-on-all-screens.ts')
      return simWorldFailure('host scene registration incorrect', JSON.stringify(rows));
    const { simWorldScenarios: delivered } = await import('./host-welcomes-on-all-screens.js');
    if (delivered.length !== 1 || delivered[0]?.id !== 'HOST-WELCOMES-ON-ALL-SCREENS' || typeof delivered[0]?.run !== 'function')
      return simWorldFailure('host scene missing', 'Expected the original host scene');
    const result = await delivered[0].run(ctx);
    if (!result.ok) return result;
    ctx.recorder.event('host-scene.casing', { protectedName, registered: true });
    return { ok: true };
  },
}];
