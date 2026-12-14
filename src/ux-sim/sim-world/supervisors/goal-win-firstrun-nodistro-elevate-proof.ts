import fixtures from '../../worlds/packs/supervisors/goal-win-firstrun-nodistro-elevate-proof.yaml';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const runWorker = promisify(execFile);
type Observation = { kind: string; kitMode?: string; modes: string[]; elevations: boolean[]; calls: string[][] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-WIN-FIRSTRUN-NODISTRO-ELEVATE-PROOF',
  title: 'WSL no distribution does not request UAC',
  async run(ctx) {
    const { stdout } = await runWorker(process.execPath, [resolve(fixtures.runner), JSON.stringify(fixtures.fixtures), ctx.universeRoot]);
    const evidence = JSON.parse(stdout) as { noDistro: Observation; noWsl: Observation; listError: Observation; listErrorUnsigned: Observation; noWslLocalized: Observation };
    const { noDistro, noWsl, listError, listErrorUnsigned, noWslLocalized } = evidence;
    ctx.recorder.event('windows.first_run', evidence);
    if (noDistro.kind !== 'wsl-no-distro' || noDistro.kitMode !== 'user' || noDistro.modes.join() !== 'user' || noDistro.elevations.join() !== 'false' ||
        noWsl.kind !== 'wsl-missing' || noWsl.kitMode !== 'elevate' || noWsl.modes.join() !== 'elevate' || noWsl.elevations.join() !== 'true' ||
        noWslLocalized.kind !== 'wsl-missing' || noWslLocalized.kitMode !== 'elevate' || noWslLocalized.elevations.join() !== 'true' || noWslLocalized.calls.length !== 0 ||
        [listError, listErrorUnsigned].some((error) => error.kind !== 'down' || error.modes.length !== 0 || error.elevations.length !== 0)) {
      return { ok: false, reason: 'Windows first-run classification or elevation mismatch', diff: JSON.stringify(evidence) };
    }
    return { ok: true };
  },
}];
