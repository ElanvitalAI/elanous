import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { simWorldScenarios as ownerScenes } from './CANARY-FAIL-REACHES-ITS-OWNER.js';
import { periodic } from '../ops/trigger-groups-owner-budget.js';
import { closeRequest, loadRailPolicy, openRequest } from '../../../kit/stage-ledger/rail.js';
import { queueCanary, canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { applyCanaryFact } from '../../../worker/fleet-canary.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPEN-FINDINGS-CLOSED-TRIGGER-START-RATE-SATURATED',
  title: 'Current canary results reach their owner',
  async run(ctx) {
    const periodicResult = await periodic(ctx);
    assert.deepEqual(periodicResult, { ok: true });
    // Real harvest and observer, real failure inbox and incident store. The boundary
    // devices fail the probes; the scene observes the resulting reports and closure.
    const result = await ownerScenes[0]!.run(ctx);
    assert.deepEqual(result, { ok: true });

    // An unsuccessful install is not evidence of a new installed version.
    const root = join(ctx.universeRoot, 'invalid-install');
    const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'controller' };
    const request = { kind: 'rail', door: 'rail run', actor: 'graph:rail' };
    const opened = openRequest(io, { ...request, actor: { actor: request.actor, basis: 'sim' } });
    assert.ok(opened.ok);
    assert.ok(closeRequest(io, { ...request, id: opened.id }, { rc: 1, target: 'f'.repeat(40) }));
    const db = canaryLedger(root);
    const before = db.query('SELECT * FROM installs').all();
    db.close();
    assert.equal(queueCanary(root, opened.id), false);
    const after = canaryLedger(root);
    try {
      assert.deepEqual(after.query('SELECT * FROM installs').all(), before);
      assert.deepEqual(after.query('SELECT * FROM events').all(), []);
    } finally { after.close(); }
    // A request to open a non-existent install fails before creating any fact.
    assert.throws(() => applyCanaryFact(root, 'e'.repeat(40), true), /Cannot open bulk placement without every gating probe/);
    const unchanged = canaryLedger(root);
    try {
      assert.deepEqual(unchanged.query('SELECT * FROM installs').all(), before);
      assert.deepEqual(unchanged.query('SELECT * FROM events').all(), []);
    } finally { unchanged.close(); }
    ctx.recorder.event('failed-install-refused', { reason: 'unsuccessful rail result' });
    return { ok: true };
  },
}];
