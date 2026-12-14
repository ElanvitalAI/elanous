// DR-RAIL-FREEZE-TTL — live reviver over the trigger registry of this state root (the HQ's registry) · called by both sweep doors.
import { openTriggerRegistry, reviveTrigger } from '../../loops/trigger-registry.js';
import { readHolds, reviveTriggersOf } from '../../hold-ledger/hold-ledger.js';
import { reviveExpiredHoldTriggers, type HoldReviveRow } from './index.js';

export function liveReviveExpiredHoldTriggers(stateRoot: string, now: Date = new Date()): HoldReviveRow[] {
  const holds = readHolds(stateRoot, now);
  if (!holds.some((h) => h.state === 'expired' && reviveTriggersOf(h.unlock).length)) return [];
  const db = openTriggerRegistry(stateRoot);
  try {
    return reviveExpiredHoldTriggers(holds, {
      row: (id) => { const r = db.query('SELECT stage, updated_at FROM graph_trigger_registry WHERE graph_id = ?').get(id) as { stage: string; updated_at: string } | null; return r ? { stage: r.stage, updatedAt: r.updated_at } : null; },
      revive: (id) => { reviveTrigger(db, id, now); },
    }, now.getTime());
  } finally { db.close(); }
}
