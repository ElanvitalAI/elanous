import { strict as assert } from 'node:assert';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { MINUTE_MS, recordRelayMinute, relayCapacityTick } from '../../../llm/brain-relay/capacity.js';
import { liveRelayPolicy } from '../../../llm/brain-relay/policy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-HQ-RELAY-SESSIONS-OPS-VALUE-PROOF',
  title: 'Relay saturation opens audited slots only with payer headroom',
  async run({ universeRoot: stateRoot }) {
    let at = Date.now();
    const policy = () => liveRelayPolicy(stateRoot, new Date(at)).policy;
    const initial = policy();
    const { windowMin, step } = initial.capacity!;
    const b = Object.values(initial.backends).find(x => x.enabled && x.autoscale !== false)!;
    const key = `llm/mix.yaml#hq_relay.backends.${b.id}.max_sessions`;
    const limit = () => policy().backends[b.id]!.maxSessions;
    const op = (key: string, value: number) => setOpsValue({ key, value, by: 'OP', why: 'SimKit burst' }, { stateRoot });
    assert.equal((await op('llm/mix.yaml#hq_relay.queue_wait_sec', 0)).ok, true);
    assert.equal(policy().queueWaitSec, 0);
    let pace = 1;
    const admission = new RelayAdmission(policy(), { payerFactor: () => pace });
    const leases = [];
    for (let i = 0; i < b.maxSessions; i++) {
      const slot = await admission.admit(b.id, String(i));
      assert.ok(slot.ok);
      leases.push(slot);
    }
    const sample = async (busy: boolean, sampledPace = 1) => {
      if (busy) {
        const result = await admission.admit(b.id, 'overflow');
        assert.ok(!result.ok && result.refusal === 'saturated');
      }
      pace = sampledPace;
      at += MINUTE_MS;
      const fact = recordRelayMinute(admission, policy(), stateRoot, at)!.backends.find(s => s.backend === b.id)!;
      assert.equal(fact.refusedSaturated, Number(busy));
      assert.equal(fact.inUse, busy ? b.maxSessions : 0);
      assert.equal(fact.paceFactor, pace);
    };
    const tick = () => relayCapacityTick(stateRoot, new Date(at), () => pace);
    for (let i = 0; i < windowMin; i++) {
      await sample(true);
      if (i + 1 < windowMin) { await tick(); assert.equal(limit(), b.maxSessions); }
    }
    pace = 0;
    await tick();
    assert.equal(limit(), b.maxSessions);
    pace = 1;
    await sample(true, 0); // cap reached between the refusal and the sample
    pace = 1;
    await tick();
    assert.equal(limit(), b.maxSessions);
    for (let i = 0; i < windowMin; i++) await sample(true);
    await relayCapacityTick(stateRoot, new Date(at + MINUTE_MS), () => pace);
    assert.equal(limit(), b.maxSessions);
    await tick();
    await tick();
    assert.equal(limit(), b.maxSessions + step);
    const store = OpsValueStore.open(stateRoot, { readonly: true })!;
    try {
      assert.deepEqual(store.history(key).map(r => [r.by, r.type, r.value]), [['GUARDIAN', 'set', b.maxSessions + step]]);
    } finally { store.close(); }
    admission.setPolicy(policy());
    const extra = await admission.admit(b.id, 'overflow');
    assert.ok(extra.ok);
    extra.release();
    for (const slot of leases) slot.release();
    await sample(false); // releases still count as activity
    await tick();
    assert.equal(limit(), b.maxSessions + step);
    for (let i = 0; i < windowMin; i++) await sample(false);
    await tick();
    assert.equal(limit(), b.maxSessions);
    return { ok: true };
  },
}];
