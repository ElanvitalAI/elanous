import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { liveIncidentIo, postIncidentMail } from '../../../kit/incident/live.js';
import { readIntake } from '../../../kit/cos-capacity/live.js';
import { runCapacitySupervisor } from '../../../kit/cos-capacity/supervisor.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-4C55897E-6576-1-REST-W2-REST-ORIGINAL-BASELINE',
  title: 'Original W2 delivery scope and omitted regressions remain green',
  async run(ctx) {
    const root = join(ctx.universeRoot, `baseline-${ctx.engine}-${ctx.seed}`);
    const store = new MsgStore(join(root, 'msg', 'messages.db'));
    const start = new Date('2026-12-14T00:00:00Z');
    try {
      const io = liveIncidentIo(root, (key, to, body, meta) => postIncidentMail(store, { key, from: 'PULSE', to, body, meta }), { now: () => start });
      assert.ok(io?.notify);
      for (const id of ['absent', 'late', 'timely']) {
        io.notify({ kind: 'mail', to: 'OP', role: 'owner', key: `unmapped-${id}`, body: id,
          dedupeKey: `baseline-sensor-${id}`, mailKind: 'event', actionRequired: false,
          threadRef: `incident:unmapped-${id}` });
      }
      const rows = readIntake(root);
      assert.deepEqual(rows.map(row => [row.reason, row.owner, typeof row.due]), [
        ['ownerless', 'ORG-SENSOR', 'number'],
        ['ownerless', 'ORG-SENSOR', 'number'],
        ['ownerless', 'ORG-SENSOR', 'number'],
      ], 'W2 ownerless routing and SLA scope');
      const due = rows[0]!.due!;
      assert.equal(runCapacitySupervisor(root, 'verify', due - 1).missing, 0, 'before deadline');
      assert.equal(runCapacitySupervisor(root, 'verify', due).missing, 3, 'delivery is not response');

      const reply = (id: string, time: number) => {
        const mail = store.findByProvenanceKey(`baseline-sensor-${id}`)!;
        const response = store.append({ from: 'ORG-SENSOR', to: 'PULSE', body: `response ${id}`, replyTo: mail.id });
        store.db.query('UPDATE msg_messages SET created_at = ? WHERE id = ?').run(new Date(time).toISOString(), response.id);
      };
      reply('timely', due - 1);
      reply('late', due + 1);
      assert.equal(runCapacitySupervisor(root, 'verify', due + 2).missing, 2, 'missing and late response detection');
      assert.equal(runCapacitySupervisor(root, 'verify', due + 2).missing, 2, 'repeated inspection is stable');

      io.notify({ kind: 'mail', to: 'OP', role: 'owner', key: 'subject-lost:baseline-named', body: 'Subject unavailable',
        dedupeKey: 'baseline-named-owner', mailKind: 'request', actionRequired: true,
        threadRef: 'incident:subject-lost:baseline-named' });
      const named = readIntake(root).find(row => row.id === 'baseline-named-owner');
      assert.equal(named?.owner, 'GUARDIAN', 'named owner routing is preserved');
      assert.equal(typeof named?.due, 'number', 'named owner SLA is preserved');
      assert.equal(runCapacitySupervisor(root, 'verify', Math.max(named!.due!, due + 2)).missing, 3, 'named owner deadline remains inspected');

      const cardRoot = join(ctx.universeRoot, `card-${ctx.engine}-${ctx.seed}`);
      const cardStore = new MsgStore(join(cardRoot, 'msg', 'messages.db'));
      try {
        const cardIo = liveIncidentIo(cardRoot, (key, to, body, meta) => postIncidentMail(cardStore, { key, from: 'PULSE', to, body, meta }), { now: () => start });
        assert.ok(cardIo?.notify);
        cardIo.notify({ kind: 'mail', to: 'OP', role: 'owner', key: 'unmapped-card', body: 'Check',
          dedupeKey: 'baseline-card', mailKind: 'event', actionRequired: false,
          threadRef: 'incident:unmapped-card' });
        const cardRow = readIntake(cardRoot)[0]!;
        assert.equal(typeof cardRow.due, 'number', 'card regression has a deadline');
        assert.equal(runCapacitySupervisor(cardRoot, 'card', cardRow.due! - 1).cards, 0, 'no card before deadline');
        assert.equal(runCapacitySupervisor(cardRoot, 'card', cardRow.due!).cards, 1, 'one card at deadline');
        assert.equal(runCapacitySupervisor(cardRoot, 'card', cardRow.due!).cards, 0, 'retry does not duplicate the card');
        assert.deepEqual(cardStore.list('OP').map(message => message.body), [
          'ORG-SENSOR missed the response deadline for baseline-card: Check',
        ], 'omitted response-card behavior');
      } finally {
        cardStore.close();
      }

      ctx.recorder.event('original-baseline', { ownerless: 3, missingOrLate: 2, card: 1, namedOwner: 'GUARDIAN' });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'original W2 baseline regression', diff: String(error) };
    } finally {
      store.close();
    }
  },
}];
