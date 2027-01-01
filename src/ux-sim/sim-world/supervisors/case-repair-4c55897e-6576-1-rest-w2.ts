import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { liveIncidentIo, postIncidentMail } from '../../../kit/incident/live.js';
import { readIntake } from '../../../kit/cos-capacity/live.js';
import { runCapacitySupervisor } from '../../../kit/cos-capacity/supervisor.js';
import { simWorldScenarios as existing } from './goal-cos-noreply-echo-to-sender-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...existing[0]!,
  id: 'CASE-REPAIR-4C55897E-6576-1-REST-W2',
  title: 'Ownerless sensor responses remain detectable after a missed deadline; ownerless intake retains missed sensor responses',
  async run(ctx) {
    const existingResult = await existing[0]!.run(ctx);
    if (!existingResult.ok) return existingResult;
    const root = join(ctx.universeRoot, `sensor-${ctx.engine}-${ctx.seed}`);
    const store = new MsgStore(join(root, 'msg', 'messages.db'));
    const start = new Date('2026-12-14T00:00:00Z');
    try {
      const io = liveIncidentIo(root, (key, to, body, meta) => postIncidentMail(store, { key, from: 'PULSE', to, body, meta }), { now: () => start });
      assert.ok(io?.notify);
      for (const id of ['absent', 'late', 'timely']) io.notify({ kind: 'mail', to: 'OP', role: 'owner', key: `unmapped-${id}`, body: id, dedupeKey: `sensor-${id}`, mailKind: 'event', actionRequired: false, threadRef: `incident:unmapped-${id}` });
      const rows = readIntake(root);
      assert.deepEqual(rows.map(r => [r.reason, r.owner, typeof r.due]), [['ownerless', 'ORG-SENSOR', 'number'], ['ownerless', 'ORG-SENSOR', 'number'], ['ownerless', 'ORG-SENSOR', 'number']]);
      const due = rows[0]!.due!;
      assert.equal(runCapacitySupervisor(root, 'verify', due - 1).missing, 0);
      assert.equal(runCapacitySupervisor(root, 'verify', due).missing, 3, 'delivery alone is not a response');
      const reply = (id: string, time: number) => {
        const mail = store.findByProvenanceKey(`sensor-${id}`)!;
        const response = store.append({ from: 'ORG-SENSOR', to: 'PULSE', body: `response ${id}`, replyTo: mail.id });
        store.db.query('UPDATE msg_messages SET created_at = ? WHERE id = ?').run(new Date(time).toISOString(), response.id);
      };
      reply('timely', due - 1);
      reply('late', due + 1);
      assert.equal(runCapacitySupervisor(root, 'verify', due + 2).missing, 2, 'missing and late remain detectable');
      assert.equal(runCapacitySupervisor(root, 'verify', due + 2).missing, 2, 'repeated inspection preserves the result');
      io.notify({ kind: 'mail', to: 'OP', role: 'owner', key: 'subject-lost:prior', body: 'Subject unavailable', dedupeKey: 'prior-named-owner', mailKind: 'request', actionRequired: true, threadRef: 'incident:subject-lost:prior' });
      const prior = readIntake(root).find(r => r.id === 'prior-named-owner');
      assert.equal(prior?.owner, 'GUARDIAN', 'named owner routing is unchanged');
      assert.equal(typeof prior?.due, 'number', 'named owner keeps its SLA');
      assert.equal(runCapacitySupervisor(root, 'verify', Math.max(prior!.due!, due + 2)).missing, 3, 'named owner SLA remains checked');
      ctx.recorder.event('ownerless-sensor', { missing: 2, timely: 1 });
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'ownerless sensor response', diff: String(error) }; }
    finally { store.close(); }
  },
}];
