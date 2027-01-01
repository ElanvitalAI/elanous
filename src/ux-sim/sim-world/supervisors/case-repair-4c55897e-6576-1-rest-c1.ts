import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { liveIncidentIo, postIncidentMail } from '../../../kit/incident/live.js';
import { raise, readIncidents } from '../../../kit/incident/index.js';
import { readIntake, recordIntake } from '../../../kit/cos-capacity/live.js';
import { inspectIntake } from '../../../kit/cos-capacity/index.js';
import { runCapacitySupervisor } from '../../../kit/cos-capacity/supervisor.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-4C55897E-6576-1-REST-C1',
  title: 'OP ownership and ownerless response deadline',
  async run(ctx) {
    {
    const recipients: string[] = [];
    const io = liveIncidentIo(ctx.universeRoot, (_key, to) => recipients.push(to));
    assert.ok(io);
    const now = new Date();
    const incident = raise(io, { key: 'readback:wake:C1', owner: 'OP', coordinator: 'OP', by: 'WATCH', detail: 'Readback failed', actionRequired: true }, now);
    assert.equal(incident.incident?.owner, 'OP');
    assert.deepEqual(recipients, ['OP']);
    const row = readIntake(ctx.universeRoot)[0];
    assert.equal(row?.owner, 'OP');
    assert.equal(row?.decision, 'op');
    assert.equal(readIncidents(io)[0]?.state, 'detected');
    const root = join(ctx.universeRoot, 'ownerless');
    let clock = now.getTime();
    const store = new MsgStore(join(root, 'msg', 'messages.db'), { now: () => new Date(clock) });
    try {
      const incidentIo = liveIncidentIo(root, () => {}, { intake: false });
      assert.ok(incidentIo);
      raise(incidentIo, { key: 'readback:wake:open', owner: 'OP', by: 'WATCH', detail: 'Still open' }, now);
      const intake = recordIntake(root, { id: 'ownerless-c1', at: clock, source: 'bus', sender: 'WATCH', kind: 'unmapped-ownerless', incident_key: 'readback:wake:open', body: 'Needs an owner', actionRequired: true });
      assert.equal(intake?.owner, 'ORG-SENSOR');
      assert.equal(intake?.reason, 'ownerless');
      assert.ok(intake?.due);
      postIncidentMail(store, { key: 'ownerless-c1', from: 'WATCH', to: 'ORG-SENSOR', body: 'Needs an owner', meta: { incidentKey: 'ownerless-c1' } });
      const request = store.list('ORG-SENSOR')[0];
      assert.ok(request);
      assert.equal(runCapacitySupervisor(root, 'verify', intake.due).missing, 1);
      clock = intake.due;
      store.post({ from: 'ORG-SENSOR', to: 'WATCH', kind: 'reply', verb: 'fact', body: 'Investigating the missing owner', replyTo: request.id });
      assert.equal(runCapacitySupervisor(root, 'verify', intake.due).missing, 0);
      assert.equal(readIncidents(incidentIo)[0]?.state, 'detected');
    } finally { store.close(); }
    }
    ctx.readProduct('src/kit/cos-capacity/index.ts');
    ctx.readProduct('src/kit/incident/live.ts');
    const at = Date.parse('2026-12-28T10:00:00Z');

    const readbackRoot = join(ctx.universeRoot, 'readback');
    const recipients: string[] = [];
    const io = liveIncidentIo(readbackRoot, (_key, to) => { recipients.push(to); return true; }, { now: () => new Date(at) });
    if (!io?.notify) return { ok: false, diff: 'incident io unavailable' };
    io.notify({ kind: 'mail', to: 'OP', role: 'owner', key: 'readback:bounce:HAND-05:msg:1',
      body: 'Readback failed', dedupeKey: 'readback-sim-1', mailKind: 'request', actionRequired: true,
      threadRef: 'incident:readback:bounce:HAND-05:msg:1' });
    const readback = readIntake(readbackRoot)[0];
    const c1 = readback?.owner === 'OP' && readback.decision === 'direct' && readback.reason !== 'ownerless'
      && recipients[0] === 'OP' && readback.due === undefined;
    ctx.recorder.event('c1.op-readback', { owner: readback?.owner, decision: readback?.decision, reason: readback?.reason, recipient: recipients[0] });

    const wakeReadbackRoot = join(ctx.universeRoot, 'wake-readback');
    const wakeRecipients: string[] = [];
    const wakeReadbackIo = liveIncidentIo(wakeReadbackRoot, (_key, to) => { wakeRecipients.push(to); return true; }, { now: () => new Date(at) });
    if (!wakeReadbackIo?.notify) return { ok: false, diff: 'wake readback io unavailable' };
    const wakeNotice = { kind: 'mail' as const, to: 'OP', role: 'owner' as const, key: 'readback:wake:SIM', body: 'Wake failed', dedupeKey: 'wake-readback-1', mailKind: 'request' as const, actionRequired: true, threadRef: 'incident:readback:wake:SIM' };
    wakeReadbackIo.notify(wakeNotice);
    wakeReadbackIo.notify(wakeNotice);
    const wakeReadback = readIntake(wakeReadbackRoot);
    const wakeReadbackOk = wakeReadback.length === 1 && wakeReadback[0]?.owner === 'OP' && wakeReadback[0]?.reason !== 'ownerless' && wakeRecipients.every(to => to === 'OP') && wakeRecipients.length > 0;
    ctx.recorder.event('c1.wake-readback', { rows: wakeReadback.length, owner: wakeReadback[0]?.owner, recipients: wakeRecipients });

    const overdueRoot = join(ctx.universeRoot, 'sensor-overdue');
    const overdue = recordIntake(overdueRoot, { id: 'sensor-overdue', at, source: 'incident', sender: 'INCIDENT',
      kind: 'unmapped:incident', incident_key: 'unmapped:incident', body: 'Unmapped incident', actionRequired: true });
    if (!overdue?.due) return { ok: false, diff: 'ORG-SENSOR due was not recorded' };
    const overdueResult = runCapacitySupervisor(overdueRoot, 'card', overdue.due);

    const answeredRoot = join(ctx.universeRoot, 'sensor-answered');
    const answered = recordIntake(answeredRoot, { id: 'sensor-answered', at, source: 'incident', sender: 'INCIDENT',
      kind: 'unmapped:incident', incident_key: 'unmapped:incident', body: 'Unmapped incident', actionRequired: true });
    if (!answered?.due) return { ok: false, diff: 'ORG-SENSOR answered due was not recorded' };
    const answeredResult = inspectIntake([answered], [{ id: answered.id, deliveredAt: answered.due - 1 }], answered.due);
    const lateResponse = inspectIntake([answered], [{ id: answered.id, deliveredAt: answered.due + 1 }], answered.due);
    const c1Sla = overdue.owner === 'ORG-SENSOR' && overdueResult.cards === 1
      && answeredResult.length === 0 && lateResponse[0]?.body.includes('first-response deadline') === true;
    ctx.recorder.event('c1.sensor-first-response', { overdueCards: overdueResult.cards, answeredCards: answeredResult.length, lateResponse: lateResponse.length });
    const e1Root = join(ctx.universeRoot, 'existing-liaison');
      const e1Recipients: string[] = [];
      const e1Io = liveIncidentIo(e1Root, (_key, to) => { e1Recipients.push(to); return true; }, { now: () => new Date(at) });
    if (!e1Io?.notify) return { ok: false, diff: 'existing liaison io unavailable' };
    e1Io.notify({ kind: 'mail', to: 'OP', role: 'owner', key: 'subject-lost:sim', body: 'Subject unavailable',
      dedupeKey: 'existing-liaison-1', mailKind: 'request', actionRequired: true, threadRef: 'incident:subject-lost:sim' });
    const e1 = e1Recipients[0] === 'GUARDIAN';
    ctx.recorder.event('e1.existing-liaison', { recipient: e1Recipients[0] });
    const wakeRoot = join(ctx.universeRoot, 'ownerless-wake');
    const store = new MsgStore(join(wakeRoot, 'msg', 'messages.db'), { now: () => new Date(at + 1) });
    let wakeOk = false;
    try {
      const wakeIo = liveIncidentIo(wakeRoot, (key, to, body, meta) => postIncidentMail(store, { key, from: 'WATCH', to, body, meta }), { now: () => new Date(at) });
      if (!wakeIo) return { ok: false, diff: 'wake incident io unavailable' };
      raise(wakeIo, { key: 'unmapped-wake:SIM', owner: 'OP', coordinator: 'OP', by: 'WATCH', detail: 'Wake failed', actionRequired: true }, new Date(at));
      const wake = readIntake(wakeRoot)[0];
      const mail = store.list('ORG-SENSOR')[0];
      if (wake?.due !== undefined && mail) {
        store.append({ from: 'ORG-SENSOR', to: 'WATCH', kind: 'reply', body: 'unknown', replyTo: mail.id });
        const unknown = runCapacitySupervisor(wakeRoot, 'verify', wake.due).missing;
        store.append({ from: 'ORG-SENSOR', to: 'WATCH', kind: 'reply', body: 'handled', replyTo: mail.id, result: { state: 'done' } });
        const handled = runCapacitySupervisor(wakeRoot, 'verify', wake.due).missing;
        wakeOk = wake.reason === 'ownerless' && wake.owner === 'ORG-SENSOR' && unknown === 1 && handled === 0;
        ctx.recorder.event('c1.wake-handling', { owner: wake.owner, unknown, handled });
      }
    } finally { store.close(); }
    if (!c1 || !wakeReadbackOk || !c1Sla || !e1 || !wakeOk) return { ok: false, diff: JSON.stringify({ c1, wakeReadbackOk, c1Sla, e1, wakeOk, readback, overdueCards: overdueResult.cards, answeredCards: answeredResult.length, e1Recipient: e1Recipients[0] }) };
    return { ok: true };
  },
}];
