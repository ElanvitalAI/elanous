// GUARDIAN-SPOT-DECISION-STALL — the desk's «no candidate» refusals wake the guardian-spot-workers graph in the same pulse (the graph
// alone reserves or starts a worker). Kept in the kit (PLUGIN-FIRST-RATCHET: no new exported logic on the supervisor paths).

/** Wake the registered graph in this pulse. Only the graph may reserve or start a worker. */
export function wakeSpotWorkers(stateRoot: string, responses: readonly import('./capacity.js').ResponseRow[], now: Date) {
  const refused = responses.filter(r => r.requestKind === 'scale-up' && r.decision === 'refused');
  if (!refused.length) return null;
  const desk = require('./live.js') as typeof import('./live.js');
  const streaks = desk.activeRefusals(desk.readCapRows(desk.capacityLedgerPath(stateRoot)), +now);
  const asks = refused.filter(r => streaks.some(s => s.requestId === r.requestId)
    || Number.isFinite(r.noCandidateNeed) && (r.noCandidateNeed ?? 0) > 0);
  if (!asks.length) return null;
  const { openTriggerRegistry, requestFire, listLiveTriggers } = require('../../loops/trigger-registry.js') as typeof import('../../loops/trigger-registry.js');
  const graph = 'guardian-spot-workers';
  const db = openTriggerRegistry(stateRoot);
  try {
    if (streaks.length && !listLiveTriggers(db).some(t => t.graphId === graph)) {
      const { raiseCard } = require('../op-phase/live.js') as typeof import('../op-phase/live.js');
      const { planRefusalEscalation } = require('../capacity-door/live.js') as typeof import('../capacity-door/live.js');
      for (const e of planRefusalEscalation(streaks, new Set(), +now, [])) {
        if (e.card) raiseCard(stateRoot, e.card.key, 'OP', 'GUARDIAN', 'Spot trigger unavailable. ' + e.card.detail, now);
      }
      return null;
    }
    return requestFire(db, graph, now, `no candidate: ${asks.map(r => r.requestId).join(',')}`);
  } finally { db.close(); }
}
