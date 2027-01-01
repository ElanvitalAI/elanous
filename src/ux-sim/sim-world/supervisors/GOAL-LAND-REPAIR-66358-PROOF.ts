import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66358-PROOF',
  title: 'Both Nexus build devices remain registered and work',
  async run(ctx) {
    const pack = Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/nexus/build-sim-device.yaml', 'utf8')) as { scenarios: { id: string; module: string }[] };
    const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/nexus/build-sim-device.json', 'utf8')) as { entries: Record<string, { expect: string }> };
    for (const [id, module] of [
      ['NEXUS-APP-BUILD-SIM-DEVICE', 'src/ux-sim/sim-world/nexus/build-sim-device.ts'],
      ['NEXUS-BUILD-SIM-DEVICE', 'src/ux-sim/sim-world/nexus/nexus-page-store-device.ts'],
    ] as const) {
      const rows = pack.scenarios.filter(row => row.id === id);
      if (rows.length !== 1 || rows[0]?.module !== module || table.entries[`nexus/${id}`]?.expect !== 'green') {
        return simWorldFailure(`Nexus scene registration or expectation missing: ${id}`);
      }
      const result = await runSimWorlds({ stateRoot: join(ctx.universeRoot, id), runId: id, worldId: 'nexus', only: id, seed: ctx.seed, engine: 'both', isolate: 'inline', expectBaseFile: null });
      if (!result.ok || result.scenarios.length !== 2 || result.scenarios.some(row => row.actual !== 'pass' || row.verdict !== 'pass')) {
        return simWorldFailure(`Nexus scene failed: ${id}`, JSON.stringify(result.scenarios));
      }
    }
    return { ok: true };
  },
}];
