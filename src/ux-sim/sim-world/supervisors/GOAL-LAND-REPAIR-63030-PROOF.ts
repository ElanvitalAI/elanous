import { join } from 'node:path';
import { runOffice } from '../../../land-graph/win-office.js';
import { officeFixture } from './win-virtual-office-clones.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63030-PROOF',
  title: 'Office add preserves members and main admission refusal',
  async run(ctx) {
    const f = officeFixture(join(ctx.universeRoot, 'office'), 'happy');
    await runOffice('up', 'sim-carrier', 3, f.d);
    const before = await runOffice('status', 'sim-carrier', undefined, f.d);
    const protectedIds = before.members.flatMap(m => [m.name, m.uuid]);
    f.calls.length = 0;
    const after = await runOffice('add', 'sim-carrier', undefined, f.d);
    if (after.readyCount !== 4 || after.members.filter(m => m.phase === 'prepared').length !== 4)
      return simWorldFailure('four ready members', JSON.stringify(after));
    if (f.calls.some(args => args.some(arg => protectedIds.includes(arg))))
      return simWorldFailure('existing members untouched', JSON.stringify(f.calls));
    f.d.freeGb = () => 0;
    f.calls.length = 0;
    let refusal = '';
    try { await runOffice('add', 'sim-carrier', undefined, f.d); } catch (error) { refusal = String(error); }
    if (!refusal.includes('Insufficient or unknown carrier free RAM') || f.calls.length !== 0)
      return simWorldFailure('add refuses low RAM before carrier calls', refusal);
    const g = officeFixture(join(ctx.universeRoot, 'low-ram'), 'low-ram');
    let upRefusal = '';
    try { await runOffice('up', 'sim-carrier', 3, g.d); } catch (error) { upRefusal = String(error); }
    if (!upRefusal.includes('0.00 GB available') || !upRefusal.includes('3 members') || g.calls.length !== 0)
      return simWorldFailure('up retains main low RAM detail', upRefusal);
    ctx.recorder.event('office.add-admission-proof', { ready: 4, existingTouched: false, lowRamRefused: true });
    return { ok: true };
  },
}];
