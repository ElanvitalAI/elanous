// E1: re-detecting an open incident must not replace its existing liaison owner.
// The retired-owner migration itself is not yet implemented or exercised here.
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { loadIncidentPolicy, raise, readIncidents } from '../../../kit/incident/index.js';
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
      return { ok: true };
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  },
}];
