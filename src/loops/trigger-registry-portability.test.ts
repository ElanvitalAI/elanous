import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exerciseBackupChainTail, triggerHomeLiterals } from '../ux-sim/sim-world/ops/backup-chain-tail-home-literal.js';

for (const mode of ['portable', 'same-host', 'legacy', 'legacy-existing'] as const) {
  test(`backup tail graph launches from the local installation (${mode})`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'backup-tail-trigger-'));
    try {
      const result = await exerciseBackupChainTail(root, mode);
      expect({ issues: result.issues, events: result.events, details: result.details }).toMatchObject({
        issues: [], events: expect.arrayContaining(['launched', 'fired']),
      });
      expect(result.launchedGraph).toBe(result.targetGraph);
      expect(result).toMatchObject({
        storedFile: 'graphs/triggers/hq-backup-chain-tail.yaml',
        file: 'graphs/triggers/hq-backup-chain-tail.yaml',
        stage: 'live',
        wouldRun: result.expectedCommand,
        goal: result.expectedGoal,
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test('shipped trigger YAML contains no home literals', () => {
  expect(triggerHomeLiterals()).toEqual([]);
});
