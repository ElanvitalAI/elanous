import { expect, test } from 'bun:test';
import { runSimKit } from '../../simkit/run.js';
import policy from '../../../../graphs/policies/browser-companion.yaml';
import { POLICY } from '../../../browser-companion/companion-scene-fixture.js';

test('extension retry settings mirror the YAML source', () => {
  const shipped = POLICY as unknown as { reconnectMs: number; reconnectMaxMs: number };
  expect(shipped.reconnectMs).toBe(policy.extension.reconnect_ms);
  expect(shipped.reconnectMaxMs).toBe(policy.extension.reconnect_max_ms);
});

for (const edge of ['PROOF', 'REPEATED-LOSS', 'PROFILE-HANDOFF', 'RETRY-AFTER-HANDOFF', 'STALE-WELCOME', 'DENIED']) {
  test(`hub reconnect ${edge}`, async () => {
    const id = `GOAL-BROWSER-HUB-COMPANION-RECONNECT-${edge}`;
    const result = await runSimKit({ ref: `supervisors/${id}`,
      seeds: [1], isolate: 'inline', publish: () => null, sourceHead: null });
    expect(result.receipt.scenes).toEqual([id]);
    expect(result.receipt.verdict).toBe('green');
  }, 30_000);
}
