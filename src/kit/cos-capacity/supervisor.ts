import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendOnce } from '../../msg/append-once.js';
import { MsgStore } from '../../msg/msg-store.js';
import { loadIncidentPolicy, readIncidents } from '../incident/index.js';
import { recordFailure } from '../failure-inbox/index.js';
import { inspectIntake, intakeKpis, type IntakeReceipt } from './index.js';
import { readIntake } from './live.js';

const HOUR_MS = 60 * 60_000;

export function runCapacitySupervisor(root: string, action: string, now = Date.now()) {
  const rows = readIntake(root);
  const kpis = intakeKpis(rows.filter(row => now - row.decidedAt < HOUR_MS && row.decidedAt <= now));
  const candidates = rows.filter(row => row.intervention === 'stop' ||
    (row.due !== undefined && row.due <= now && (row.decision === 'direct' || row.grade === 'crown')));
  if (candidates.length === 0) return { ...kpis, missing: 0, cards: 0 };
  const store = new MsgStore(join(root, 'msg', 'messages.db'));
  try {
    const { policy } = loadIncidentPolicy();
    const incidents = policy ? readIncidents({ stateRoot: root, policy }) : [];
    const receipts: IntakeReceipt[] = candidates.map(row => {
      const mail = store.findByProvenanceKey(row.id) ?? store.db.query(
        `SELECT created_at AS createdAt FROM msg_messages
         WHERE recipient = ? AND EXISTS (SELECT 1 FROM json_each(refs_json) WHERE value = ?) LIMIT 1`,
      ).get(row.owner, `cos-intake:${row.id}`) as { createdAt: string } | null;
      const incident = incidents.find(item => item.key === row.incident_key && item.state === 'resolved');
      return { id: row.id, deliveredAt: mail ? Date.parse(mail.createdAt) : undefined,
        closedAt: incident ? Date.parse(incident.updatedAt) : undefined };
    });
    const pending = inspectIntake(candidates, receipts, now).filter(card =>
      !store.findByProvenanceKey(`cos-card:${card.reason}:${card.id}`));
    let cards = 0;
    if (action === 'card') {
      for (const card of pending) {
        // A missed deadline is work, not a question for OP (12-23): one repair goal for each owner and kind of incident, and a line to the
        // owner. The inbox counts a repeat on the same goal. A goal it cannot take now leaves the card for the next pass.
        const row = candidates.find(r => r.id === card.id);
        if (card.reason === 'owner-sla' && row?.owner) {
          const owner = row.owner, what = (row.incident_key ?? row.kind ?? 'incident').replace(/^pr-\d+-/u, 'pr-').split(':')[0]!;
          let goal: string;
          try {
            goal = recordFailure(`${owner} does not close «${what}» in time`, { kind: 'loop', ref: `owner-sla:${owner}:${what}`, by: 'COS', source: card.id, evidence: card.body,
              done: `The next «${what}» is closed by ${owner} before its deadline.` }, root, now);
          } catch { continue; }
          if (appendOnce(store, `cos-card:${card.reason}:${card.id}`, () => ({
            from: 'COS', to: owner, kind: 'coord', intent: 'info', body: `${card.body}\nRepair goal: ${goal}`, refs: ['door-tier:inspector', `failure:${goal}`],
          })).fresh) cards++;
          continue;
        }
        if (appendOnce(store, `cos-card:${card.reason}:${card.id}`, () => ({
          from: 'COS', to: 'OP', kind: 'request', intent: 'decision', needsAck: true, body: card.body,
          refs: ['door-tier:inspector'],
        })).fresh) cards++;
      }
    }
    return { ...kpis, missing: pending.length, cards };
  } finally {
    store.close();
  }
}

const CAPACITY_ACTIONS = ['verify', 'card'] as const;

/** The graph step's only door. An action outside verify|card is one refusal line and writes nothing —
 *  an empty ledger, a missing id, silence, or a step this kit is not allowed to run. */
export function capacityGraphStep(root: string, action: string):
  | ReturnType<typeof runCapacitySupervisor>
  | { refused: string } {
  if (!CAPACITY_ACTIONS.includes(action as typeof CAPACITY_ACTIONS[number])) {
    return { refused: `refused: ${action || 'empty action'} is outside verify|card` };
  }
  const result = runCapacitySupervisor(root, action);
  if (action === 'verify') {
    mkdirSync(join(root, 'cos'), { recursive: true });
    writeFileSync(join(root, 'cos', 'inspection.json'), JSON.stringify(result));
  }
  return result;
}
