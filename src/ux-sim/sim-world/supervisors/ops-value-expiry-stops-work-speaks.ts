// Exercise the real write, hourly audit and durable mail doors with a synthetic clock.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runAudit } from '../../../kit/landing-audit/live.js';
import { postIncidentMail } from '../../../kit/incident/live.js';
import { resetOpsValuesMemo, setOpsValue } from '../../../kit/ops-values/live.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPS-VALUE-EXPIRY-STOPS-WORK-SPEAKS',
  title: 'A lane that expires off warns its owner',
  async run({ universeRoot }) {
    const key = 'fleet-conductor.yaml#yield.subagent_share';
    const end = Date.parse('2099-01-01T20:00:00.000Z');
    const previous = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = universeRoot;
    resetOpsValuesMemo();
    mkdirSync(join(universeRoot, 'land-graph'), { recursive: true });
    writeFileSync(join(universeRoot, 'land-graph', 'train.jsonl'), '');
    const store = openMsgStore(join(universeRoot, 'mail.db'));
    let down = false;
    const put = async (untilMs: number) => assert.equal((await setOpsValue(
      { key, value: '0.5', by: 'TC', why: 'synthetic measurement', untilMs },
      { stateRoot: universeRoot, now: new Date(end - 48 * 3600000) },
    )).ok, true);
    const audit = (nowMs: number) => runAudit({ stateRoot: universeRoot, nowMs, run: () => ({ rc: 0, out: 'ok' }), incidents: null,
      expiryMail: (mailKey, to, body, deadlineAt) => !down && postIncidentMail(store, { from: 'LANDING-AUDIT', key: mailKey, to, body, meta: { actionRequired: true, deadlineAt } }).fresh });
    const messages = () => store.listByRecipient('TC', 0, 50).filter(m => m.body.includes(key));
    try {
      // E1: renewal outside the notice window is not a warning about the old expiry.
      await put(end); await put(end + 48 * 3600000);
      audit(end - 3600000); assert.equal(messages().length, 0, 'renewed override must not warn');
      // C1 and U1: the down mail door is retried; the successful run is still before expiry.
      await put(end); down = true; audit(end - 2 * 3600000); assert.equal(messages().length, 0);
      down = false; audit(end - 3600000); audit(end - 1800000);
      const got = messages();
      assert.equal(got.length, 1, 'one warning to the owner');
      assert.equal(got[0]!.body.includes('fleet-conductor.yaml#yield.subagent_share = 0.5 · ends 2099-01-01T20:00:00.000Z · it goes to 0 by itself'), true, 'warning contains key, expiry and fallback');
      assert.equal(got[0]!.body.split('\n').filter(l => l.includes(`${key} = `)).length, 1, 'one line for one value');
      // A rejected no-head sign retry with a changed body must be a new row.
      const order = store.post({ from: 'OP', to: 'JUDGE-BUTLER', kind: 'request', body: 'Sign the initial order',
        refs: ['act:judge-sign', 'cell:EXPIRY-SIGN-RETRY', 'code:no-scene'] });
      const refusal = store.recordReceipt({ messageId: order.id, recipient: 'JUDGE-BUTLER', source: 'loop-agent',
        state: 'rejected', reason: 'code:no-scene EXPIRY-SIGN-RETRY' });
      assert.equal(refusal.recorded, true, 'expected the initial sign order to be rejected');
      const retry = store.post({ from: 'OP', to: 'JUDGE-BUTLER', kind: 'request', body: 'Sign the revised order',
        refs: ['act:judge-sign', 'cell:EXPIRY-SIGN-RETRY', 'code:no-scene'] }, { dedupe: true });
      assert.equal(retry.id !== order.id, true, 'expected a new row for the changed no-head retry');
      assert.equal(retry.deduped === true, false, 'expected the changed no-head retry not to be deduped');
      const signRows = store.listByRecipient('JUDGE-BUTLER', 0, 50, { includeAcked: true })
        .filter(m => m.refs?.includes('cell:EXPIRY-SIGN-RETRY'));
      assert.equal(signRows.length, 2, 'expected two durable sign-order rows');
      return { ok: true };
    } finally {
      store.close();
      if (previous === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previous;
      resetOpsValuesMemo();
    }
  },
}];
