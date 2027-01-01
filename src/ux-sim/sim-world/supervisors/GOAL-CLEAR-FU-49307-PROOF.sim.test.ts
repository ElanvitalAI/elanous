import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-CLEAR-FU-49307-PROOF.js';

test('GOAL-CLEAR-FU-49307-PROOF places CLEAR-FU-49307 again after failure and harvests its open PR', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'clear-fu-49307-proof-'));
  try {
    const events: unknown[] = [];
    const result = await simWorldScenarios[0]!.run({
      universeRoot,
      recorder: { event: (name: string, data: unknown) => events.push({ name, data }) },
    } as never);
    expect(result).toEqual({ ok: true });
    expect(events).toContainEqual({
      name: 'goal.placed-again',
      data: { id: 'CLEAR-FU-49307', launches: 2, pr: 123 },
    });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
