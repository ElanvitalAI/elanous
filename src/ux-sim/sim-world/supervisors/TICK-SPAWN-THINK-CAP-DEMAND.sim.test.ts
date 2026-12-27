import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setOpsValue, resetOpsValuesMemo } from '../../../kit/ops-values/live.js';
import { simWorldScenarios } from './TICK-SPAWN-THINK-CAP-DEMAND.js';

test('registered scene proves demand and fail-closed capacity on the trigger entrypoint', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'think-cap-scene-'));
  try {
    const stateRoot = join(universeRoot, 'think-cap');
    const floorPolicy = await setOpsValue({ key: 'tick-spawn.yaml#max_children', value: '7', by: 'GUARDIAN', why: 'Preserve the four-slot demand fixture' }, { stateRoot });
    const ceilingPolicy = await setOpsValue({ key: 'tick-spawn.yaml#max_children_ceiling', value: '30', by: 'GUARDIAN', why: 'Preserve the fifteen-loop demand fixture' }, { stateRoot });
    expect(floorPolicy.ok).toBe(true);
    expect(ceilingPolicy.ok).toBe(true);
    resetOpsValuesMemo();
    const events: unknown[] = [];
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (_kind: string, data: unknown) => events.push(data) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events).toEqual([{
      blocked: 15, starts: 19, waiting: 15, reason: 'demand',
      cap: 19, // 출처: #49287 — floor 4 plus 15 waiting
      closedCap: 4, closedReason: 'load-unreadable', closedDeferred: true,
    }]);
  } finally {
    resetOpsValuesMemo();
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
