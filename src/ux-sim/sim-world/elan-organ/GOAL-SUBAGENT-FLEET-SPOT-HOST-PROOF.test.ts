import { expect, test } from 'bun:test';
import { proveSpotSubagent, validSpotProof } from './GOAL-SUBAGENT-FLEET-SPOT-HOST-PROOF.js';

for (const edge of ['run', 'preempt', 'missing-deps'] as const) {
  test(`spot subagent real heartbeat/relay/pull entry: ${edge}`, async () => {
    const result = await proveSpotSubagent(edge);
    expect(result.statuses.every(s => s === 200)).toBe(true);
    expect(validSpotProof(edge, result)).toBe(true);
  });
}
