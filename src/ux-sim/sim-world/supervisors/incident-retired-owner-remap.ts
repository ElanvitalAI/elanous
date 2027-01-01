// E1: re-detecting an open incident must not replace its existing liaison owner.
// C1: open OPC incidents migrate and new OPC raises resolve to the current liaison actor.
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { loadIncidentPolicy, raise, readIncidents } from '../../../kit/incident/index.js';
import { deliverableAddress } from '../../../kit/mail-door/readers.js';
import { loadLiaisonMap } from '../../../kit/liaison/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INCIDENT-RETIRED-OWNER-REMAP',
  title: 'Existing liaison incident owner stays pinned',
  async run(ctx) {
    const stateRoot = mkdtempSync(join(ctx.universeRoot, 'incident-owner-'));
    try {
      const { policy, error } = loadIncidentPolicy();
      if (!policy) return simWorldFailure(`incident policy unreadable: ${error}`);
      const io = { stateRoot, policy };
      const now = new Date('2026-12-13T00:00:00Z');
      const first = raise(io, { key: 'absent:outcome-wake-unconfirmed@2026-12-13', owner: 'COS', by: 'OUTCOME-CHECK', detail: 'wake not confirmed' }, now);
      const again = raise(io, { key: 'absent:outcome-wake-unconfirmed@2026-12-13', owner: 'OPC', by: 'OUTCOME-CHECK', detail: 'wake not confirmed' }, now);
      const incidents = readIncidents(io);
      const observed = { first: first.outcome, again: again.outcome, owners: incidents.map(i => i.owner) };
      ctx.recorder.event('incident-owner', observed);
      if (JSON.stringify(observed) !== JSON.stringify({ first: 'opened', again: 'merged', owners: ['COS'] }))
        return simWorldFailure(`E1 expected opened, merged, [COS]; observed ${JSON.stringify(observed)}`);

      const opcKeys = [
        'absent:outcome-wake-unconfirmed@2026-12-13:opc-1',
        'absent:outcome-wake-unconfirmed@2026-12-13:opc-2',
        'absent:outcome-wake-unconfirmed@2026-12-13:opc-3',
      ];
      const openedOpc = opcKeys.map(key => raise(io, { key, owner: 'OPC', by: 'OUTCOME-CHECK', detail: 'wake not confirmed' }, now));
      const newRaise = raise(io, { key: 'absent:outcome-wake-unconfirmed@2026-12-13:new', owner: 'OPC', by: 'OUTCOME-CHECK', detail: 'wake not confirmed' }, now);
      const liaison = loadLiaisonMap();
      const liaisonActors = liaison ? [...liaison.actors.keys()] : [];
      const currentOwner = deliverableAddress('OPC');
      const afterC1 = readIncidents(io);
      const c1Observed = {
        opened: openedOpc.map(result => result.outcome),
        openOpcOwners: afterC1.filter(i => opcKeys.includes(i.key)).map(i => i.owner),
        openNonLiaisonOwners: afterC1.filter(i => opcKeys.includes(i.key) && !liaisonActors.includes(i.owner)).map(i => i.owner),
        newRaise: newRaise.outcome,
        newOwner: afterC1.find(i => i.key === 'absent:outcome-wake-unconfirmed@2026-12-13:new')?.owner ?? null,
      };
      ctx.recorder.event('incident-retired-owner-remap', c1Observed);
      if (JSON.stringify(c1Observed.opened) !== JSON.stringify(['opened', 'opened', 'opened'])
        || JSON.stringify(c1Observed.openOpcOwners) !== JSON.stringify([currentOwner, currentOwner, currentOwner])
        || c1Observed.openNonLiaisonOwners.length !== 0)
        return simWorldFailure(`C1 expected 3 open OPC incidents migrated to liaison actor ${currentOwner} with no non-liaison owners; observed ${JSON.stringify(c1Observed)}`);
      if (c1Observed.newRaise !== 'opened' || c1Observed.newOwner !== currentOwner)
        return simWorldFailure(`C1 expected a new OPC raise to resolve to current liaison actor ${currentOwner}; observed ${JSON.stringify(c1Observed)}`);
      return { ok: true };
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  },
}];
