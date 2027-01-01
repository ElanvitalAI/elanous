import { join } from 'node:path';
import { runOffice } from '../../../land-graph/win-office.js';
import { officeFixture } from './win-virtual-office-clones.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66022-PROOF',
  title: 'Disk admission and clone isolation work together',
  async run(ctx) {
    const f = officeFixture(join(ctx.universeRoot, 'office'), 'happy');
    f.d.diskFreePct = () => 0;
    // source: #66022 (three-member office admission)
    for (const action of ['first', 'repeat']) {
      let error = '';
      try { await runOffice('up', 'sim-carrier', 3, f.d); } catch (e) { error = String(e); }
      if (error !== 'Error: Insufficient carrier free disk space; no members can be admitted' || f.calls.some(c => c[0] === 'clone'))
        return simWorldFailure(`${action}: ${error}`, 'low disk must refuse all clones');
    }
    f.d.diskFreePct = () => 100;
    await runOffice('up', 'sim-carrier', 3, f.d);
    const clones = f.calls.filter(c => c[0] === 'clone');
    const isolated = f.calls.filter(c => c[0] === 'set' && c.includes('--startup-view') && c.includes('headless') && c.includes('--clipboard-mode') && c.includes('off'));
    const verified = f.calls.filter(c => c[0] === 'list' && c[1] === '-i' && c[2] === '-j');
    f.d.diskFreePct = () => null;
    let error = '';
    try { await runOffice('add', 'sim-carrier', undefined, f.d); } catch (e) { error = String(e); }
    ctx.recorder.event('office.disk-and-isolation', { clones: clones.length, isolated: isolated.length, verified: verified.length, error });
    if (clones.length !== 3 || isolated.length !== 3 || verified.length !== 3 || error !== 'Error: Carrier free disk space is unknown; no members can be admitted' || f.calls.filter(c => c[0] === 'clone').length !== 3)
      return simWorldFailure('disk admission or isolation did not hold', 'both behaviors must be observed');
    await runOffice('down', 'sim-carrier', undefined, f.d);
    return { ok: true };
  },
}];
