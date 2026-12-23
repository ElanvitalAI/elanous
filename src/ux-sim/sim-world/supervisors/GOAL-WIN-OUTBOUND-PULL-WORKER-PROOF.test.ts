import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios as lifecycle } from './win-pull-lifecycle.js';
import { createPullWorkerScenarios, simWorldScenarios, type PullWorkerFault } from './GOAL-WIN-OUTBOUND-PULL-WORKER-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const scene of [...simWorldScenarios, ...lifecycle]) test(scene.title, async () => {
  const root = mkdtempSync(join(tmpdir(), 'win-worker-'));
  try {
    expect(await scene.run({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const fault of ['lease-refused', 'result-refused', 'execute-hang'] as const satisfies readonly PullWorkerFault[]) {
  for (const id of ['GOAL-WIN-OUTBOUND-PULL-WORKER-PROOF', 'GOAL-WIN-OUTBOUND-PULL-WORKER-PROOF-lost-network']) {
    test(`${id} fails within timeout on ${fault}`, async () => {
      const root = mkdtempSync(join(tmpdir(), 'win-worker-fault-'));
      try {
        const scene = createPullWorkerScenarios(fault, fault === 'execute-hang' ? 50 : undefined).find(s => s.id === id)!;
        const outcome = await scene.run({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext);
        expect(outcome.ok).toBe(false);
        if (!outcome.ok) {
          const expected = fault === 'lease-refused' ? '/lease' : fault === 'result-refused' ? '/result' : 'timed out';
          expect(outcome.diff).toContain(expected);
        }
      } finally { rmSync(root, { recursive: true, force: true }); }
    }, 1000);
  }
}
