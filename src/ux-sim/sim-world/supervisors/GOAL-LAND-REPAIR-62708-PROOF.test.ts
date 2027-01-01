import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-62708-PROOF.js';

test('supervisors/GOAL-LAND-REPAIR-62708-PROOF', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-repair-62708-'));
  try {
    const events: string[] = [];
    const result = await simWorldScenarios[0]!.run({
      universeRoot,
      seed: 1,
      recorder: { event: (name: string) => events.push(name) },
    } as never);
    expect(result).toEqual({ ok: true });
    expect(events).toContain('land-repair-62708-verified');
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 30_000);
