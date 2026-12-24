// Partial evidence for the owner mapping; unknown-kind consolidation remains outstanding.
import { loadIncidentPolicy, raise, readIncidents, type IncidentIo } from '../../../kit/incident/index.js';
import { simWorldScenarios as parent } from './incident-real-owner-by-kind.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INCIDENT-REAL-OWNER-BY-KIND-REST-OWNER-MAP',
  title: 'Incident owner mapping uses the operations ledger',
  async run(ctx) {
    const prior = await parent[0]!.run(ctx);
    if (!prior.ok) return prior;
    const io: IncidentIo = { stateRoot: ctx.universeRoot, policy: loadIncidentPolicy().policy! };
    const now = new Date('2026-12-22T00:00:00Z');
    const mapped = raise(io, { key: 'els-update-all:host-a', owner: 'OP', by: 'WATCH', detail: 'failure' }, now);
    if (mapped.outcome !== 'opened' || mapped.incident?.owner !== 'RELEASE-ROCKET')
      return simWorldFailure('operations mapping must select RELEASE-ROCKET');
    const named = raise(io, { key: 'remote-build-lag:host-b', owner: 'TC', by: 'WATCH', detail: 'failure' }, now);
    if (named.outcome !== 'opened' || named.incident?.owner !== 'GUARDIAN')
      return simWorldFailure('operations mapping must override a named non-OP owner');
    const response = raise(io, { key: 'pr-600-merge-conflict', owner: 'WORK-01', by: 'WATCH', detail: 'failure' }, now);
    if (response.outcome !== 'opened' || response.incident?.owner !== 'WORK-01')
      return simWorldFailure('response-only incidents retain their named repair owner');
    const fallback = raise(io, { key: 'unmapped-fault:host-b', owner: 'OP', by: 'WATCH', detail: 'failure' }, now);
    if (fallback.outcome !== 'opened' || fallback.incident?.owner !== 'WATCH')
      return simWorldFailure('OP must not own a new incident');
    if (readIncidents(io).some(i => i.owner === 'OP')) return simWorldFailure('no new incident may belong to OP');
    return { ok: true };
  },
}];
