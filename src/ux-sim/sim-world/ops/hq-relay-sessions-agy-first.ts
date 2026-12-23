import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { loadRelayPolicy, relayBrainFor } from '../../../llm/brain-relay/policy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-RELAY-SESSIONS-AGY-FIRST',
  title: 'HQ relay prioritizes agy across twelve capsules',
  async run(ctx) {
    const file = join(ctx.universeRoot, 'mix.yaml');
    copyFileSync(join(import.meta.dir, '../../../../graphs/policies/llm/mix.yaml'), file);
    const live = loadRelayPolicy(file);
    deepStrictEqual(live.errors, []);
    const p = { ...live.policy, queueWaitSec: 0.01 };
    deepStrictEqual(p.order, ['agy', 'codex', 'claude', 'grok']);
    deepStrictEqual(['agy', 'codex', 'claude', 'grok'].map(id => p.backends[id]!.maxSessions), [6, 3, 2, 1]);
    equal(relayBrainFor(p, 'spot-capsule', false).model, 'hq:agy');
    const factor = (payer: string) => payer === 'grok' ? 0 : null;
    const admission = new RelayAdmission(p, { payerFactor: factor });
    const results = await Promise.all(Array.from({ length: 12 }, async (_, i) => {
      for (const id of p.order) {
        const r = await admission.admit(id, `capsule-${i}`, undefined, { queue: false });
        if (r.ok) return id;
      }
      const r = await admission.admit('agy', `capsule-${i}`);
      equal(r.ok, false);
      if (!r.ok) equal(r.refusal, 'saturated');
      return null;
    }));
    deepStrictEqual(results, [...Array(6).fill('agy'), ...Array(3).fill('codex'), ...Array(2).fill('claude'), null]);
    ok(results.filter(x => x === null).length <= 1);
    equal(admission.snapshot().find(s => s.backend === 'claude')!.running, 2);
    const capped = new RelayAdmission(p, { payerFactor: payer => payer === p.backends.agy!.payer ? 0 : null });
    const denied = await capped.admit('agy', 'probe', undefined, { queue: false });
    deepStrictEqual(!denied.ok && denied.refusal, 'payer-at-cap');
    equal(relayBrainFor(p, 'spot-capsule', false, payer => payer === p.backends.agy!.payer ? 0 : null).model, 'hq:codex');
    ctx.recorder.event('relay.sessions', { results });
    return { ok: true };
  },
}];
