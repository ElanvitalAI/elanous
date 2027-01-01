import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { raise, readIncidents } from '../../../kit/incident/index.js';
import { liveIncidentIo, postIncidentMail } from '../../../kit/incident/live.js';
import { recordIntake } from '../../../kit/cos-capacity/live.js';

function ownerlessRequest(root: string, store: MsgStore, id: string) {
  const row = recordIntake(root, { id, at: Date.now(), source: 'bus', sender: 'WATCH', kind: 'unmapped-ownerless', body: 'Needs an owner', actionRequired: true });
  assert.ok(row);
  postIncidentMail(store, { key: id, from: 'WATCH', to: 'ORG-SENSOR', body: 'Needs an owner', meta: { incidentKey: id } });
  return row;
}
import { runCapacitySupervisor } from '../../../kit/cos-capacity/supervisor.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-4C55897E-6576-1-REST-W1',
  title: 'Ownerless handling response leaves incident open',
  async run(ctx) {
    const store = new MsgStore(join(ctx.universeRoot, 'msg', 'messages.db'));
    try {
      const io = liveIncidentIo(ctx.universeRoot, (key, to, body, meta) => postIncidentMail(store, { key, from: 'WATCH', to, body, meta }), { intake: false });
      assert.ok(io);
      const now = new Date();
      const result = raise(io, { key: 'readback:wake:HAND-SIM', owner: 'OP', coordinator: 'OP', by: 'WATCH', detail: 'Readback failed', actionRequired: true }, now);
      assert.equal(result.incident?.owner, 'OP');
      const repeated = raise(io, { key: 'readback:wake:HAND-SIM', owner: 'OP', coordinator: 'OP', by: 'WATCH', detail: 'Readback failed again', actionRequired: true }, now);
      assert.equal(repeated.outcome, 'merged');
      assert.equal(readIncidents(io).length, 1);
      assert.equal(readIncidents(io)[0]?.meta.count, 2);
      const row = ownerlessRequest(ctx.universeRoot, store, 'ownerless-w1');
      assert.equal(row?.reason, 'ownerless');
      assert.equal(row?.owner, 'ORG-SENSOR');
      assert.ok(row?.due);
      const request = store.list('ORG-SENSOR')[0];
      assert.ok(request);
      store.append({ from: 'ORG-SENSOR', to: 'WATCH', kind: 'reply', body: 'Ownerless intake handled', replyTo: request.id, result: { state: 'done', summary: 'Handled' } });
      assert.equal(readIncidents(io)[0]?.state, 'detected');
      assert.equal(runCapacitySupervisor(ctx.universeRoot, 'card', row.due).missing, 0);
      assert.equal(failures(ctx.universeRoot).filter(f => f.by === 'COS').length, 0);
      assert.equal(readIncidents(io)[0]?.state, 'detected');
      for (const response of ['receipt', 'assignment'] as const) {
        const root = join(ctx.universeRoot, response);
        const responseStore = new MsgStore(join(root, 'msg', 'messages.db'));
        try {
          const responseIo = liveIncidentIo(root, (key, to, body, meta) => postIncidentMail(responseStore, { key, from: 'WATCH', to, body, meta }), { intake: false });
          assert.ok(responseIo);
          const raised = raise(responseIo, { key: `readback:wake:${response}`, owner: 'OP', coordinator: 'OP', by: 'WATCH', detail: 'Readback failed', actionRequired: true }, new Date());
          assert.equal(raised.incident?.owner, 'OP');
          const intake = ownerlessRequest(root, responseStore, `ownerless-${response}`);
          assert.equal(intake?.reason, 'ownerless');
          assert.equal(intake?.owner, 'ORG-SENSOR');
          assert.ok(intake?.due);
          const request = responseStore.list('ORG-SENSOR')[0];
          assert.ok(request);
          if (response === 'receipt') {
            assert.equal(responseStore.recordReceipt({ messageId: request.id, recipient: 'ORG-SENSOR', state: 'done', source: 'cli', evidence: 'Handled intake' }).recorded, true);
          } else {
            responseStore.post({ from: 'ORG-SENSOR', to: 'WATCH', kind: 'reply', verb: 'decide', body: 'GUARDIAN will own this readback', replyTo: request.id,
              refs: ['hand-owner:GUARDIAN', `hand-deadline:${new Date(intake.due + 60_000).toISOString()}`] });
          }
          assert.equal(readIncidents(responseIo)[0]?.state, 'detected');
          assert.equal(runCapacitySupervisor(root, 'card', intake.due).missing, 0);
          assert.equal(failures(root).filter(f => f.by === 'COS').length, 0);
          assert.equal(readIncidents(responseIo)[0]?.state, 'detected');
        } finally { responseStore.close(); }
      }
      return { ok: true };
    } finally { store.close(); }
  },
}];
