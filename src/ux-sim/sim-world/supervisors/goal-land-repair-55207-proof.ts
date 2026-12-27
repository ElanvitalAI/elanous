import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { raiseCard } from '../../../kit/op-phase/live.js';
import { loadPullPolicy } from '../../../kit/work-pull/index.js';
import { syncSupplyHoleIncidents, syncSupplyHoleIncidentsWithResolveGuard } from '../../../kit/work-pull/stimulus-incident.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-55207-PROOF', title: 'Flood cases stay open under the reobservation policy',
  async run(ctx) {
    const now = new Date('2026-11-30T14:00:00.000Z');
    const policy = loadIncidentPolicy().policy;
    assert.ok(policy, 'incident policy must be readable');
    const cosRoot = join(ctx.universeRoot, 'cos');
    const cosIo = { stateRoot: cosRoot, policy };
    for (let i = 0; i < 12; i++) {
      const key = `op-phase-calibration:c${i}`;
      raiseCard(cosRoot, key, 'OP', 'COS', 'calibration', now, () => 1);
      raiseCard(cosRoot, key, 'OP', 'COS', 'calibration', now, () => 1);
    }
    assert.equal(readIncidents(cosIo).filter(i => i.key === 'flood:COS' && i.state !== 'resolved').length, 0, 'first twelve do not flood');
    raiseCard(cosRoot, 'op-phase-calibration:c12', 'OP', 'COS', 'calibration', now, () => 1);
    assert.equal(readIncidents(cosIo).filter(i => i.key === 'flood:COS' && i.state !== 'resolved').length, 1, 'one COS flood');
    const stim = loadPullPolicy().stimulus;
    assert.ok(stim, 'stimulus policy must be readable');
    const io = { stateRoot: join(ctx.universeRoot, 'supply'), policy };
    const hole = (i: number) => ({ key: `supply-hole:CELL-${i}`, cellId: `CELL-${i}`, area: 'GENERAL', owner: 'DSP', stimulus: 9, ageMin: 90, detail: `hole ${i}` });
    const holes = Array.from({ length: 12 }, (_, i) => hole(i));
    syncSupplyHoleIncidents(io, holes, now, stim);
    syncSupplyHoleIncidentsWithResolveGuard(io, holes, now, stim, false);
    for (let i = 0; i < 2000; i++) syncSupplyHoleIncidentsWithResolveGuard(io, [hole(12)], new Date(now.getTime() + (i + 1) * 1000), stim, false);
    const flood = readIncidents(io).filter(i => i.key === 'flood:WORK-STIMULUS-PULL' && i.state !== 'resolved');
    assert.equal(flood.length, 1, 'one supply flood');
    assert.equal(flood[0]!.meta.count, 2000, 'all repeats counted');
    assert.ok(flood[0]!.history.length <= 8, 'ledger stays bounded');
    ctx.recorder.step('reobserved-flood-cases');
    return { ok: true };
  },
}];
