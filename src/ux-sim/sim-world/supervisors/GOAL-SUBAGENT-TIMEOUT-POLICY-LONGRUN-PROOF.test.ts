import { expect, test } from 'bun:test';
import { subagentTimeoutBudget } from '../../../agent/subagent-timeout.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-SUBAGENT-TIMEOUT-POLICY-LONGRUN-PROOF.js';
import { createSimWorldRecorder } from '../recorder.js';

for (const scene of simWorldScenarios) test(scene.title, async () => {
  const root = mkdtempSync(join(tmpdir(), 'subagent-timeout-'));
  try {
    expect(await scene.run({ universeRoot: root, world: 'supervisors', scenarioId: scene.id, engine: 'graph', seed: 1,
      random: () => 0.5, device() { throw new Error('No device'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
      recorder: createSimWorldRecorder({ dir: root, world: 'supervisors', scenario: scene.id, engine: 'graph', seed: 1 }),
    })).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// Policy defaults from graphs/policies/subagent-timeout.yaml; checks routing to distinct budgets.
test('verb and size select distinct wall budgets; unknown profiles fail closed', async () => {
  expect(subagentTimeoutBudget('make', 'heavy').wallMs).toBe(21600000);
  expect(subagentTimeoutBudget('verify', 'heavy').wallMs).toBe(14400000);
  expect(subagentTimeoutBudget('make', 'light').wallMs).toBe(3600000);
  expect(() => subagentTimeoutBudget('unknown', 'heavy')).toThrow('Unknown subagent timeout profile');
});
