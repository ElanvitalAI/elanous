import { join } from 'node:path';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-B017424B9C893769C855-REST-OPEN',
  title: 'The registered desktop vault key scene passes on both engines',
  async run(ctx) {
    const pack = loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT);
    if (!pack.scenarios.some(row => row.id === 'BUILD-SIM-DEVICE' && row.module === 'src/ux-sim/sim-world/desktop/build-sim-device.ts')) {
      return simWorldFailure('missing desktop device', 'The existing desktop device must remain registered');
    }
    const result = await runSimWorlds({ worldId: 'desktop', only: 'BUILD-SIM-DEVICE', engine: 'both',
      seed: ctx.seed, stateRoot: join(ctx.universeRoot, 'desktop-proof'), runId: 'vault-key',
      expectBaseFile: null, isolate: 'inline' });
    const rows = result.scenarios.map(row => [row.engine, row.actual, row.verdict]);
    if (!result.ok || JSON.stringify(rows) !== JSON.stringify([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']])) {
      return simWorldFailure(JSON.stringify(rows), 'The registered desktop device must pass on both engines');
    }
    ctx.recorder.event('desktop.vault-key.both-engines', { engines: ['legacy', 'graph'] });
    return { ok: true };
  },
}];
