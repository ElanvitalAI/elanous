import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import { simWorldScenarios as train } from './fu-recovery-aa5a00aa9f5adeafad4e-11.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const proofId = 'GOAL-FU-RECOVERY-AA5A00AA9F5ADEAFAD4E-11-PROOF';
const proofModule = 'src/ux-sim/sim-world/supervisors/GOAL-FU-RECOVERY-AA5A00AA9F5ADEAFAD4E-11-PROOF.ts';
const repoRoot = resolve(import.meta.dir, '../../../..');

export async function registeredProof(packRoot = DEFAULT_SIM_WORLD_PACK_ROOT): Promise<SimWorldScenario> {
  const row = loadSimWorldPack('supervisors', packRoot).scenarios.find((item) => item.id === proofId);
  if (!row || row.module !== proofModule) throw new Error('proof not registered with the expected module');
  const modulePath = resolve(repoRoot, row.module);
  if (!existsSync(modulePath)) throw new Error('registered proof module is missing');
  const loaded = await import(pathToFileURL(modulePath).href) as { simWorldScenarios?: readonly SimWorldScenario[] };
  const scenario = loaded.simWorldScenarios?.find((item) => item.id === proofId);
  if (!scenario || typeof scenario.run !== 'function') throw new Error('registered module does not export the proof scenario');
  return scenario;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-AUTHOR-38DE90CA2E24EC24BEB4C4B8',
  title: 'Recovery re-placement and open PR harvest',
  async run(ctx) {
    let proof: SimWorldScenario;
    try {
      proof = await registeredProof();
    } catch (error) {
      ctx.recorder.event('scene-author.registration', { registered: false });
      return simWorldFailure('proof not registered', String(error));
    }
    ctx.recorder.event('scene-author.registration', { registered: true });
    const result = await proof.run(ctx);
    ctx.recorder.event('scene-author.recovery', { ok: result.ok });
    if (!result.ok) return result;
    const trainResult = await train[0]!.run(ctx);
    ctx.recorder.event('scene-author.train', { ok: trainResult.ok });
    if (!trainResult.ok) return trainResult;
    return { ok: true };
  },
}];
