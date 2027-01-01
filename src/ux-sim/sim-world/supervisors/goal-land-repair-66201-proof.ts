import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as pr66201Scenarios } from './FU-RECOVERY-2BC9A9BF26A6F3EBA896-22894-C1.js';
import { simWorldScenarios as mainScenarios } from './goal-fu-recovery-2bc9a9bf26a6f3eba896-22894-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66201-PROOF',
  title: 'PR #66201 finished child commit pathspec fix and main rename/failure handling both pass',
  async run(ctx) {
    const prRoot = join(ctx.universeRoot, 'pr-66201');
    const mainRoot = join(ctx.universeRoot, 'main-66175');
    mkdirSync(prRoot, { recursive: true });
    mkdirSync(mainRoot, { recursive: true });

    const prResult = await pr66201Scenarios[0]!.run({ ...ctx, universeRoot: prRoot });
    if (!prResult.ok) return prResult;

    const mainResult = await mainScenarios[0]!.run({ ...ctx, universeRoot: mainRoot });
    if (!mainResult.ok) return mainResult;

    ctx.recorder.event('goal-land-repair-66201.verified', { prOk: true, mainOk: true });
    return { ok: true };
  },
}];
