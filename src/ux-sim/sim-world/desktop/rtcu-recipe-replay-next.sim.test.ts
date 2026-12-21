import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './rtcu-recipe-replay-next.js';

// Contract proof budget: one scene, two seeds (renamed target and changed screen title).
for (const seed of [1, 2]) test(`RTCU-RECIPE-REPLAY-NEXT seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rtcu-replay-next-'));
  const events: unknown[] = [];
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot, seed, random: () => 0,
      recorder: { event: (_: string, data: unknown) => events.push(data) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events).toContainEqual({ seed, replanCalls: 1, repairRows: 1, thirdRunModelCalls: 0,
      promotion: 'screen-retained', failed: 'review-required' });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
