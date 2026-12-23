import { expect, test } from 'bun:test';
import { proveSpotSubagent, validSpotProof } from './GOAL-SUBAGENT-FLEET-SPOT-HOST-PROOF.js';

for (const edge of ['run', 'preempt', 'missing-deps'] as const) {
  test(`spot subagent real heartbeat/relay/pull entry: ${edge}`, async () => {
    const result = await proveSpotSubagent(edge);
    expect(result.statuses.every(s => s === 200)).toBe(true);
    expect(validSpotProof(edge, result)).toBe(true);
  });
}

import { createSpotSubagentPort } from '../../../kit/compute-grant/spot-subagent-live.js';
import type { Assignment } from '../../../kit/compute-grant/spot-run.js';
import { runSimWorlds } from '../kernel.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('the live binding refuses lost dependencies and elevated isolation before execution', async () => {
  let calls = 0;
  let available = true;
  const port = createSpotSubagentPort({ available: () => available, execute: async () => { calls++; throw Error('Execution must be refused'); } });
  const job = { capsule: 'subagent', kind: 'fleet-goal' } as Assignment;
  const hooks = { base: 'https://relay.invalid', save: async () => {} };
  expect(port.ready()).toBe(true);
  available = false;
  expect(port.ready()).toBe(false);
  await expect(port.run(job, new AbortController().signal, hooks)).rejects.toThrow('dependencies unavailable');
  available = true;
  await expect(port.run({ ...job, risk: 'untrusted-goal' } as Assignment, new AbortController().signal, hooks))
    .rejects.toThrow('dependencies unavailable');
  await expect(port.run(job, AbortSignal.abort(), hooks)).rejects.toThrow();
  expect(calls).toBe(0);
});

test('spot subagent contract and edges pass both SimKit engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-subagent-proof-'));
  try {
    for (const id of ['GOAL-SUBAGENT-FLEET-SPOT-HOST-PROOF', 'SUBAGENT-FLEET-SPOT-HOST-PREEMPT', 'SUBAGENT-FLEET-SPOT-HOST-MISSING-DEPS']) {
      const result = await runSimWorlds({ worldId: 'elan-organ', seed: 1, engine: 'both',
        only: id, stateRoot: root, runId: id, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios).toHaveLength(2);
      expect(result.scenarios.every(s => s.verdict === 'pass')).toBe(true);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
