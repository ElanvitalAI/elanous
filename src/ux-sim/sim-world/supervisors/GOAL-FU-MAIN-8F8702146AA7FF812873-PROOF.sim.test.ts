import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-FU-MAIN-8F8702146AA7FF812873-PROOF.js';

test('the recovery scene runs the focused test, replaces the capsule and harvests a simulated open PR', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fu-main-waiver-proof-'));
  const events: string[] = [];
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot, scenarioId: 'GOAL-FU-MAIN-8F8702146AA7FF812873-PROOF', recorder: { event: (name: string) => events.push(name) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events).toEqual(['recovery.test', 'recovery.replaced', 'recovery.harvest']);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 240_000);
