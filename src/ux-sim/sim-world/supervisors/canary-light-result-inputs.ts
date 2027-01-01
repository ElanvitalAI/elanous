// ELAN-ASK-RUN-D2FB53AB-6DEB-4642-A743-DF5995B878DA-1 — completed light-check inputs
import { readFileSync } from 'node:fs';
import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import { simWorldScenarios as existingScenes } from './canary-runs-one-light-check.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const inputsScene: SimWorldScenario = {
  id: 'CANARY-LIGHT-RESULT-INPUTS',
  title: 'Completed light-check result inputs are available',
  async run(ctx) {
    const pack = Bun.YAML.parse(readFileSync(new URL('../../worlds/packs/supervisors/canary-runs-one-light-check.yaml', import.meta.url), 'utf8')) as {
      fixture?: { completedGreen?: unknown; completedRed?: unknown };
    };
    const rows = loadSimWorldPack('supervisors', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.filter(row => row.id === 'CANARY-RUNS-ONE-LIGHT-CHECK');
    const expectedRows = [{ id: 'CANARY-RUNS-ONE-LIGHT-CHECK', module: 'src/ux-sim/sim-world/supervisors/canary-runs-one-light-check.ts' }];
    const expected = { completedGreen: { code: 0, stdout: 'light check passed\n', stderr: '' }, completedRed: { code: 1, stdout: '', stderr: 'light check failed\nsecondary error\n' } };
    ctx.recorder.event('inputs', { fixture: pack.fixture, rows });
    if (JSON.stringify(rows) !== JSON.stringify(expectedRows) || JSON.stringify(pack.fixture) !== JSON.stringify(expected)) {
      return simWorldFailure('canary pack registration or completed inputs changed', JSON.stringify({ rows, fixture: pack.fixture }));
    }
    const scene = existingScenes.find(row => row.id === 'CANARY-RUNS-ONE-LIGHT-CHECK');
    if (!scene || scene.title !== 'The canary also calls eln from a shell that names a test file') {
      return simWorldFailure('existing scene or promise changed', JSON.stringify(scene?.title));
    }
    return scene.run(ctx);
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [inputsScene];
