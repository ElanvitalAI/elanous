import { inspectIntake } from '../../../kit/cos-capacity/index.js';
import { simWorldFailure } from '../types.js';
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { raise, resolve, readIncidents } from '../../../kit/incident/index.js';
import { liveIncidentIo, postIncidentMail } from '../../../kit/incident/live.js';
import { readIntake } from '../../../kit/cos-capacity/live.js';
import { runCapacitySupervisor } from '../../../kit/cos-capacity/supervisor.js';
import { simWorldScenarios as w1 } from './case-repair-4c55897e-6576-1-rest-w1.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as prior } from './case-repair-4c55897e-6576-1-rest-w5.js';

const deadlineControls: SimWorldScenario = {
  id: 'CASE-REPAIR-4C55897E-6576-1-REST-W3',
  title: 'Incident resolution request deadline inspection',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'incident');
    const now = Date.parse('2026-12-28T10:00:00Z');
    const store = new MsgStore(join(root, 'msg', 'messages.db'));
    try {
      const io = liveIncidentIo(root, (key, to, body, meta) => postIncidentMail(store, { key, from: 'PULSE', to, body, ...(meta ? { meta } : {}) }), { now: () => new Date(now) });
      if (!io) return simWorldFailure('incident policy unavailable', 'policy must load');
      const opened = raise(io, { key: 'subject-lost:w3', owner: 'OP', coordinator: 'OP', by: 'PULSE', detail: 'Synthetic resolution required', actionRequired: true }, new Date(now));
      const row = readIntake(root)[0];
      if (!row || row.due === undefined) return simWorldFailure(`missing assigned resolution request or deadline: ${JSON.stringify({ opened, row })}`, 'request and deadline');
      const before = runCapacitySupervisor(root, 'verify', row.due - 1);
      const at = runCapacitySupervisor(root, 'verify', row.due);
      const sent = runCapacitySupervisor(root, 'card', row.due);
      const repeated = runCapacitySupervisor(root, 'card', row.due);
      const messages = store.list('GUARDIAN').filter(m => m.body.includes('missed the resolution deadline'));
      const actual = { outcome: opened.outcome, incident: opened.incident?.meta.actionRequired, noticeKind: opened.notices[0]?.mailKind, noticeAction: opened.notices[0]?.actionRequired, source: row.source, actionRequired: row.actionRequired, owner: row.owner, decision: row.decision, before: before.missing, at: at.missing, sent: sent.cards, repeated: repeated.cards, messages: messages.length, identifiesCase: messages[0]?.body.includes(row.id) };
      ctx.recorder.event('incident-resolution-deadline', actual);
      const expected = { outcome: 'opened', incident: true, noticeKind: 'request', noticeAction: true, source: 'incident', actionRequired: true, owner: 'GUARDIAN', decision: 'direct', before: 0, at: 1, sent: 1, repeated: 0, messages: 1, identifiesCase: true };
      if (JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure('incident resolution request inspection differs', JSON.stringify({ actual, expected }));
    } finally { store.close(); }
    // A separate universe keeps the timely closure and informational notice independent of the overdue request.
    const controlRoot = join(ctx.universeRoot, 'control');
    const controlStore = new MsgStore(join(controlRoot, 'msg', 'messages.db'));
    try {
      const io = liveIncidentIo(controlRoot, (key, to, body, meta) => postIncidentMail(controlStore, { key, from: 'PULSE', to, body, ...(meta ? { meta } : {}) }), { now: () => new Date(now) });
      if (!io) return simWorldFailure('control policy unavailable', 'policy must load');
      const opened = raise(io, { key: 'subject-lost:timely', owner: 'OP', coordinator: 'OP', by: 'PULSE', detail: 'Resolved in time', actionRequired: true }, new Date(now));
      const row = readIntake(controlRoot)[0];
      if (!row || row.due === undefined) return simWorldFailure('control deadline missing', 'timely resolution request has an SLA');
      const closed = resolve(io, 'subject-lost:timely', { by: 'OP', why: 'fixed' }, new Date(row.due));
      const result = runCapacitySupervisor(controlRoot, 'card', row.due);
      const informational = raise(io, { key: 'subject-lost:informational', owner: 'OP', coordinator: 'OP', by: 'PULSE', detail: 'Information only' }, new Date(now + 3_600_000));
      const infoRow = readIntake(controlRoot).find(item => item.incident_key === 'subject-lost:informational');
      const observed = { opened: opened.outcome, closed: closed?.state, missing: result.missing, cards: result.cards, infoNotice: informational.notices[0]?.mailKind, infoAction: infoRow?.actionRequired, infoHasDeadline: infoRow?.due !== undefined };
      const expected = { opened: 'opened', closed: 'resolved', missing: 0, cards: 0, infoNotice: 'event', infoAction: false, infoHasDeadline: false };
      ctx.recorder.event('incident-resolution-controls', observed);
      if (JSON.stringify(observed) !== JSON.stringify(expected)) return simWorldFailure('incident resolution controls differ', JSON.stringify({ observed, expected }));
    } finally { controlStore.close(); }
    // Keep the separately delivered failed-ledger-read behavior pinned through its own real supervisor scene.
    const previous = await prior[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'prior') });
    if (!previous.ok) return previous;
    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-4C55897E-6576-1-REST-W3',
  title: 'Assigned incident resolution remains overdue until resolved',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'resolution');
    const store = new MsgStore(join(root, 'msg', 'messages.db'));
    try {
      const io = liveIncidentIo(root, (key, to, body, meta) => postIncidentMail(store, { key, from: 'WATCH', to, body, meta }));
      assert.ok(io);
      const raised = raise({ ...io, notify: undefined }, { key: 'subject-lost:w3-sim', owner: 'OP', by: 'WATCH', detail: 'Resolve the lost subject', actionRequired: true }, new Date());
      assert.equal(raised.outcome, 'opened', 'raised outcome');
      assert.ok(io.notify);
      io.notify({ kind: 'mail', to: 'OP', role: 'owner', key: 'subject-lost:w3-sim', body: 'Resolve the lost subject', dedupeKey: 'w3-resolution', mailKind: 'request', actionRequired: true, threadRef: 'incident:subject-lost:w3-sim' });
      const row = readIntake(root)[0];
      assert.equal(row?.owner, 'GUARDIAN');
      assert.equal(row?.decision, 'direct');
      assert.equal(row?.actionRequired, true);
      assert.ok(row?.due);
      assert.equal(readIncidents(io)[0]?.state, 'detected');
      assert.equal(runCapacitySupervisor(root, 'verify', row.due - 1).missing, 0);
      assert.equal(runCapacitySupervisor(root, 'verify', row.due).missing, 1);
      assert.equal(runCapacitySupervisor(root, 'card', row.due).cards, 1);
      assert.equal(store.list('GUARDIAN').filter(m => m.body.includes('missed the resolution deadline')).length, 1);
      assert.equal(runCapacitySupervisor(root, 'card', row.due).cards, 0);
      assert.equal(readIncidents(io)[0]?.state, 'detected');
    } finally { store.close(); }
    const previous = await w1[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'prior-w1') });
    assert.equal(previous.ok, true);
    {
    const root = join(ctx.universeRoot, 'incident-resolution-obligation');
    const now = new Date('2026-12-28T00:00:00.000Z');
    const io = liveIncidentIo(root, () => 1, { intake: true, now: () => now });
    if (!io) return simWorldFailure('incident policy unavailable', 'C1 incident policy');

    const required = raise(io, {
      key: 'w3-resolution-obligation', owner: 'OP', coordinator: 'OP', by: 'LAND-GRAPH',
      detail: 'Incident resolution is assigned to the owner.', actionRequired: true,
    }, now);
    const informational = raise(io, {
      key: 'subject-lost:w3-informational-observation', owner: 'OP', coordinator: 'OP', by: 'LAND-GRAPH',
      detail: 'Informational observation only.',
    }, now);
    // Re-observing the same obligation must merge, not mint a second deadline row.
    const repeated = raise(io, {
      key: 'w3-resolution-obligation', owner: 'OP', coordinator: 'OP', by: 'LAND-GRAPH',
      detail: 'Incident resolution is assigned to the owner.', actionRequired: true,
    }, now);

    const rows = readIntake(root);
    const requiredRow = rows.find(row => row.kind === 'w3-resolution-obligation');
    const informationalRow = rows.find(row => row.kind === 'subject-lost:w3-informational-observation');
    const due = requiredRow?.due;
    const inspected = due === undefined ? [] : inspectIntake(rows, [], due + 1);
    const resolutionCards = inspected.filter(card => card.id === requiredRow?.id);
    const observationCards = inspected.filter(card => card.id === informationalRow?.id);
    const got = {
      requiredOutcome: required.outcome,
      repeatedOutcome: repeated.outcome,
      requiredAction: requiredRow?.actionRequired,
      requiredOwner: requiredRow?.owner,
      requiredDecision: requiredRow?.decision,
      requiredDue: due,
      informationalAction: informationalRow?.actionRequired,
      informationalDue: informationalRow?.due,
      resolutionCards: resolutionCards.map(card => ({ reason: card.reason, body: card.body })),
      observationCards,
      intakeRows: rows.length,
    };
    ctx.recorder.event('incident-resolution-obligation', got);

    if (required.outcome !== 'opened' || repeated.outcome !== 'merged' || requiredRow?.actionRequired !== true || requiredRow.owner !== 'OP' || requiredRow.decision !== 'op' || due !== undefined || resolutionCards.length !== 0)
      return simWorldFailure('unmapped OP incident ownership changed', JSON.stringify(got));
    if (informationalRow?.actionRequired !== false || informationalRow.due !== undefined || observationCards.length !== 0 || rows.length !== 2)
      return simWorldFailure('existing informational incident behavior changed', JSON.stringify(got));
    }
    const controls = await deadlineControls.run(ctx);
    if (!controls.ok) return controls;
    return { ok: true };
  },
}];
