import { join } from 'node:path';
import { runOffice } from '../../../land-graph/win-office.js';
import { officeFixture } from './win-virtual-office-clones.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-CB4D09479CBFF4EA1850D8B2-PROOF',
  title: 'Office add creates one member and respects the cap',
  async run(ctx) {
    const f = officeFixture(join(ctx.universeRoot, 'office-add'), 'happy');
    const prepare = f.d.prepare;
    const prepared: string[] = [];
    f.d.prepare = async name => { prepared.push(name); await prepare(name); };
    const before = await runOffice('up', 'sim-carrier', 3, f.d);
    const protectedIds = before.members.flatMap(m => [m.name, m.uuid]);
    prepared.length = 0;
    f.calls.length = 0;
    const after = await runOffice('add', 'sim-carrier', undefined, f.d);
    if (prepared.length !== 1 || after.readyCount !== 4 || after.members.filter(m => m.phase === 'prepared').length !== 4)
      return simWorldFailure('add prepares exactly one PC', JSON.stringify({ prepared, after }));
    if (f.calls.some(args => args.some(arg => protectedIds.includes(arg))) || prepared.some(name => protectedIds.includes(name)))
      return simWorldFailure('add does not call existing PCs', JSON.stringify(f.calls));
    await runOffice('add', 'sim-carrier', undefined, f.d);
    prepared.length = 0;
    f.calls.length = 0;
    let refusal = '';
    try { await runOffice('add', 'sim-carrier', undefined, f.d); } catch (error) { refusal = String(error); }
    const capCalls = f.calls.length;
    const atCap = await runOffice('status', 'sim-carrier', undefined, f.d);
    if (!refusal.includes('Member count outside office policy') || prepared.length !== 0 || capCalls !== 0 || atCap.readyCount !== 5 || atCap.members.filter(m => m.phase === 'prepared').length !== 5)
      return simWorldFailure('cap refuses another PC', JSON.stringify({ refusal, prepared, atCap }));
    if (f.vms.get('sim-unrelated') !== 'unrelated' || f.vms.get('sim-base') !== 'base')
      return simWorldFailure('unrelated devices remain intact', JSON.stringify([...f.vms]));
    ctx.recorder.event('office.add-cap-proof', { onePrepared: true, existingUntouched: true, capRefused: true });
    return { ok: true };
  },
}];
