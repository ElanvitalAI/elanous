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
    const incidents = policy
      ? [
          ...readIncidents({ stateRoot: root, policy }),
          ...readIncidents({ stateRoot: root, policy, domain: 'land-refusal' }),
          ...readIncidents({ stateRoot: root, policy, domain: 'pr-triage' }),
        ]
      : [];
    const receipts: IntakeReceipt[] = candidates.map(row => {
      const mail = store.findByProvenanceKey(row.id) ?? store.db.query(
        `SELECT id, sender AS "from", created_at AS createdAt FROM msg_messages
         WHERE recipient = ? AND EXISTS (SELECT 1 FROM json_each(refs_json) WHERE value = ?) LIMIT 1`,
      ).get(row.owner, `cos-intake:${row.id}`) as { id: number; from: string; createdAt: string } | null;
      const matching = incidents.filter(item => item.key === row.incident_key);
      const incident = matching.find(item => item.state === 'resolved');
      const active = matching.find(item => item.state === 'acting' && item.meta.runningStep && Number.isFinite(Date.parse(item.meta.deadlineAt)));
      const activeStepDue = active ? Date.parse(active.meta.deadlineAt) : undefined;
      const original = mail ? store.getMessage(mail.id) : null;
      // Handling the intake is not incident resolution: a delivered notice or arbitrary
      // reply is insufficient. Require structured completion or an explicit assignment.
      // A completion receipt or a decision explicitly naming an owner and deadline are
      // existing message contracts.
      const handledTimes: number[] = [];
      const responseTimes: number[] = [];
      if (row.owner === 'ORG-SENSOR' && mail) {
        const replies = store.db.query(`SELECT id, result_json AS resultJson FROM msg_messages WHERE reply_to = ? AND sender = ? AND recipient = ?`)
          .all(mail.id, row.owner, original?.from ?? '') as { id: number; resultJson: string | null }[];
        for (const { id, resultJson } of replies) {
          const reply = store.getMessage(id);
          if (!reply) continue;
          const owner = reply.refs?.find(ref => ref.startsWith('hand-owner:'))?.slice('hand-owner:'.length).trim();
          const deadline = reply.refs?.find(ref => ref.startsWith('hand-deadline:'))?.slice('hand-deadline:'.length).trim();
          const assignment = reply.verb === 'decide' && !!reply.body.trim() && reply.body.trim().toLowerCase() !== 'unknown'
            && !!owner && !['UNKNOWN', 'NONE'].includes(owner.toUpperCase()) && !!deadline
            && Number.isFinite(Date.parse(deadline)) && Date.parse(deadline) > Date.parse(reply.createdAt);
          const body = reply.body.trim();
          const response = !!body && !['unknown', 'none'].includes(body.toLowerCase())
            && reply.result?.state !== 'failed' && (reply.verb !== 'decide' || assignment || reply.result?.state === 'done');
          if (response && (resultJson === null || reply.result?.state === 'done')) {
            const at = Date.parse(reply.createdAt);
            handledTimes.push(at);
            if (row.reason === 'ownerless' && row.sender === 'INCIDENT' && row.actionRequired === false) responseTimes.push(at);
          }
        }
        const receipts = store.db.query(`SELECT at FROM msg_receipts WHERE message_id = ? AND recipient = ? AND state = 'done'`)
          .all(mail.id, row.owner) as { at: string }[];
        handledTimes.push(...receipts.map(receipt => Date.parse(receipt.at)));
      }
      const handledAt = handledTimes.find(at => Number.isFinite(at) && at >= Math.max(row.decidedAt, Date.parse(mail?.createdAt ?? '')) && at <= now && row.due !== undefined && at <= row.due);
      return { id: row.id, deliveredAt: mail ? Date.parse(mail.createdAt) : undefined,
        respondedAt: responseTimes.find(at => Number.isFinite(at) && at >= row.decidedAt && at <= now && row.due !== undefined && at <= row.due) ?? (row.actionRequired === false ? handledAt : undefined),
        closedAt: row.reason === 'ownerless' ? undefined : (incident ? Date.parse(incident.updatedAt) : undefined), handledAt,
        ...(activeStepDue !== undefined ? { activeStepDue } : {}) };
    });
    const pending = inspectIntake(candidates, receipts, now).filter(card =>
      !store.findByProvenanceKey(`cos-card:${card.reason}:${card.id}`));
    if (action !== 'card') return { ...kpis, missing: pending.length, cards: 0 };
    let cards = 0;
    for (const card of pending) {
        // A missed deadline is work, not a question for OP (12-23): one repair goal for each owner and kind of incident, and a line to the
        // owner. The inbox counts a repeat on the same goal. A goal it cannot take now leaves the card for the next pass.
        const row = candidates.find(r => r.id === card.id);
        if (card.reason === 'owner-sla' && row?.owner) {
          const owner = row.owner, what = (row.incident_key ?? row.kind ?? 'incident').replace(/^pr-\d+-/u, 'pr-').split(':')[0]!;
          const ownerless = row.reason === 'ownerless' && owner === 'ORG-SENSOR';
          let goal: string;
          try {
            goal = recordFailure(ownerless ? `Ownerless «${what}» intake was not handed off in time` : `${owner} does not close «${what}» in time`, { kind: 'loop', ref: `owner-sla:${owner}:${what}`, by: 'COS', source: card.id, evidence: card.body,
              done: ownerless ? `The next «${what}» has a named owner and deadline before the intake deadline.` : `The next «${what}» is closed by ${owner} before its deadline.` }, root, now);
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
