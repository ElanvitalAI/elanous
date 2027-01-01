// CAUSE-ELSEWHERE-45CFD91FDA — a Guardian scene must not prevent the Elan pack loading.
import { allRegisteredElanScenes } from '../../elan-sim/pack.js';
import { runElanSimFile } from '../../elan-sim/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as supervisorScenes } from './REBUILD-PR-57835-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-45CFD91FDA',
  title: 'Guardian scene registration does not break the Elan pack',
  async run(ctx) {
    const registered = allRegisteredElanScenes();
    const guardian = registered.filter(s => s.id === 'REBUILD-PR-57835-PROOF');
    if (guardian.length !== 1 || guardian[0]?.agent !== 'guardian' || !guardian[0]?.file.endsWith('/guardian/REBUILD-PR-57835-PROOF.yaml')) {
      return simWorldFailure('guardian-registration', JSON.stringify(guardian));
    }
    const module = await import('../elan/elan-sim-scenes.js');
    const brd = module.simWorldScenarios.find(s => s.id === 'BRD-RATE-VS-STOCK');
    if (!brd) return simWorldFailure('brd-registration', 'BRD-RATE-VS-STOCK missing');
    const brdResult = await brd.run(ctx);
    if (!brdResult.ok) return simWorldFailure('brd-run', JSON.stringify(brdResult));
    const receipt = await runElanSimFile(guardian[0].file, 'guardian', { universeRoot: ctx.universeRoot });
    if (receipt.receipt?.verdict !== 'pass') return simWorldFailure('guardian-run', JSON.stringify(receipt));
    const supervisor = supervisorScenes.find(s => s.id === 'REBUILD-PR-57835-PROOF');
    if (!supervisor) return simWorldFailure('supervisor-registration', 'REBUILD-PR-57835-PROOF missing');
    const result = await supervisor.run(ctx);
    if (!result.ok) return simWorldFailure('supervisor-run', JSON.stringify(result));
    return { ok: true };
  },
}];
