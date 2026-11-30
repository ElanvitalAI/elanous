// kit/outcome-check live ports — the trigger-conditions default probes (files · ledgers · JSON · turn mail) ⊕ the msg store's
// receipts (read-only). Every port fails soft to «unknown» (null), which kit/incident raises as «미측정» at the deadline —
// an unreadable confirmation is never a confirmation, and never silent either.
import type { OutcomePorts } from './index.js';
import { SEEN_STATES } from './index.js';

/** The newest seen-or-later receipt `seat` left on any mail (epoch ms) · null = none · throws when the store cannot be read. */
export function lastSeenAtOn(db: import('bun:sqlite').Database, seat: string): number | null {
  const row = db.query(`SELECT MAX(at) AS at FROM msg_receipts WHERE recipient = ? AND state IN (${SEEN_STATES.map(() => '?').join(', ')})`).get(seat, ...SEEN_STATES) as { at: string | null } | null;
  if (!row?.at) return null;
  const t = Date.parse(row.at);
  return Number.isNaN(t) ? null : t;
}

export function receiptStatesOn(db: import('bun:sqlite').Database, messageId: number): string[] {
  return (db.query('SELECT state FROM msg_receipts WHERE message_id = ?').all(messageId) as Array<{ state: string }>).map(r => r.state);
}

export function liveOutcomePorts(stateRoot: string, seatState?: string): OutcomePorts {
  const { defaultSeatStateRoot } = require('../../knowledge/docs-roots.js') as typeof import('../../knowledge/docs-roots.js');
  const { defaultConditionProbes } = require('../../loops/trigger-conditions.js') as typeof import('../../loops/trigger-conditions.js');
  return {
    conditions: defaultConditionProbes(), stateRoot, seatState: seatState ?? defaultSeatStateRoot(),
    receiptStates(messageId) {
      try {
        const { openMsgStoreReadOnly } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
        const store = openMsgStoreReadOnly();
        try { return receiptStatesOn(store.db, messageId); } finally { store.close(); }
      } catch { return null; }
    },
  };
}

/** The `msg post` door (11-30 ⑭ «not confirmed» repeated, no incident): a wake the seat's pane did not confirm expects the
 *  seat to SEE the mail within the `wake` contract — walked by the auditor (checker), owned by the sender, 2nd → coordinator.
 *  Fail-soft: the post is already durable; a broken policy / contract file registers nothing (the auditor line names it). */
export function expectDoorWake(input: { from: string; to: string; messageId: number }, now = new Date(), stateRoot?: string): string {
  try {
    const { loadIncidentPolicy } = require('../incident/index.js') as typeof import('../incident/index.js');
    const { elanousStateRoot } = require('../../autopilot/state-paths.js') as typeof import('../../autopilot/state-paths.js');
    const k = require('./index.js') as typeof import('./index.js');
    const { policy, error } = loadIncidentPolicy();
    const { contracts, error: cErr } = k.loadOutcomeContracts();
    if (!policy || !contracts) return `not registered — ${error ?? cErr}`;
    const r = k.expectOutcome({ stateRoot: stateRoot ?? elanousStateRoot(), policy }, contracts,
      { action: 'wake', target: input.to, by: input.from, ref: `msg:${input.messageId}`, checker: contracts.doorChecker }, now);
    return 'registered' in r ? `expect seen by ${r.registered.deadlineAt.slice(11, 16)}Z` : `uncontracted — ${r.uncontracted}`;
  } catch (e) { return `not registered — ${e instanceof Error ? e.message : String(e)}`; }
}
