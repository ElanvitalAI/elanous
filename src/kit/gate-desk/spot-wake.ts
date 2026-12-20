// GUARDIAN-SPOT-DECISION-STALL — the desk's «no candidate» refusals wake the guardian-spot-workers graph in the same pulse (the graph
// alone reserves or starts a worker). Kept in the kit (PLUGIN-FIRST-RATCHET: no new exported logic on the supervisor paths).

/** Wake the registered graph in this pulse. Only the graph may reserve or start a worker. */
export function wakeSpotWorkers(stateRoot: string, responses: readonly import('./capacity.js').ResponseRow[], now: Date) {
  const asks = responses.filter(r => r.requestKind === 'scale-up' && r.decision === 'refused'
    && Number.isFinite(r.noCandidateNeed) && (r.noCandidateNeed ?? 0) > 0);
  if (!asks.length) return null;
  const { openTriggerRegistry, requestFire } = require('../../loops/trigger-registry.js') as typeof import('../../loops/trigger-registry.js');
  const db = openTriggerRegistry(stateRoot);
  try {
    return requestFire(db, 'guardian-spot-workers', now, `no candidate: ${asks.map(r => r.requestId).join(',')}`);
  } finally { db.close(); }
}
