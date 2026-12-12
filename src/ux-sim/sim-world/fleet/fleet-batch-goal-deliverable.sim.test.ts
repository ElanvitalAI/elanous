import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { batchGoalDeliverable } from './fleet-batch-goal-deliverable.js';
import { simWorldScenarios } from './fleet-batch-stale-lease.js';
import type { SimWorldScenarioContext } from '../types.js';

test('batch goals still deliver their specified body', async () => {
  const result = await batchGoalDeliverable();
  expect(result).toMatchObject({ ok: true });
});

test('the same synthetic goal relaunches only after its dead holder is reaped', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fleet-batch-dead-holder-'));
  const events: Array<{ kind: string; data: unknown }> = [];
  try {
    const scenario = simWorldScenarios.find((s) => s.id === 'FLEET-BATCH-STALE-LEASE');
    expect(scenario).toBeDefined();
    const ctx = {
      universeRoot,
      recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) },
    } as unknown as SimWorldScenarioContext;
    expect(await scenario!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([
      { kind: 'fleet.batch.holder-alive', data: { closed: 0, state: 'refused', launches: 0 } },
      { kind: 'fleet.batch.holder-exited', data: {
        closed: [{ seat: 'FLEET-BATCH@SIM#101', cell: 'PARENT-SUB-1', why: 'holder-gone' }],
        goalId: 'sub-1#1', state: 'done', launches: ['Implement sub-cell one'],
      } },
    ]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
