// Partial evidence: flood ownership only; the other cell requirements remain outstanding.
import { loadIncidentPolicy, raise, readIncidents, type IncidentIo } from '../../../kit/incident/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INCIDENT-REAL-OWNER-BY-KIND',
  title: 'Flood incidents return to their detector',
  async run({ universeRoot }) {
    const io: IncidentIo = { stateRoot: universeRoot, policy: loadIncidentPolicy().policy! };
    const at = new Date('2026-12-22T00:00:00Z');
    for (let i = 0; i < 12; i++) {
      if (raise(io, { key: `rail:${i}`, owner: 'TC', by: 'GUARDIAN', detail: 'fault' }, at).outcome !== 'opened')
        return simWorldFailure('the first twelve incidents must open');
      if (raise(io, { key: `rail:${i}`, owner: 'TC', by: 'GUARDIAN', detail: 'fault' }, at).outcome !== 'merged')
        return simWorldFailure('the first twelve incidents must merge on reobservation');
    }
    const result = raise(io, { key: 'rail:12', owner: 'TC', by: 'GUARDIAN', detail: 'fault' }, at);
    const flood = readIncidents(io).find(i => i.key === 'flood:GUARDIAN');
    if (result.outcome !== 'flooded' || flood?.owner !== 'GUARDIAN' || flood.meta.folded?.kinds.rail !== 1)
      return simWorldFailure('the flood must name its detector and record the collapsed kind');
    return { ok: true };
  },
}];
