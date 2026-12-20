import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-GOAL-CLEAR-AND-CROWN-GOAL-SWITCH-PROOF.js';

test('goal clear and crown switch scene', async () => {
  const root = mkdtempSync(join(tmpdir(), 'goal-proof-test-'));
  const events: unknown[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'GOAL-GOAL-CLEAR-AND-CROWN-GOAL-SWITCH-PROOF', seed: 1, engine: 'graph', universeRoot: root, recorder: { event: (name: string, value: unknown) => events.push({ name, value }) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([
      { name: 'goal.clear-result', value: { processExit: 0, goalId: 'goal:100', diskGoal: null, replayApplied: false } },
      { name: 'goal.state-write-failure', value: { reported: true, memoryGoal: undefined, diskGoal: null, restartedGoal: null } },
      { name: 'goal.process-restart', value: { pid: expect.any(Number), clearGoal: null, clearReplay: false, closed: ['goal:100'], switchApplied: false, switchGoal: null } },
      { name: 'goal.clear-and-crown-switch', value: { clear: true, restart: true, disabled: true, invalid: true, structured: true, legacy: true, replay: true } },
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 90_000);
