import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-62078-PROOF.js';

test('work disk fallback, independent root safety, placement and per-volume cleanup', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-repair-62078-'));
  try {
    const events: string[] = [];
    const result = await simWorldScenarios[0]!.run({ universeRoot, seed: 1, recorder: { event: (name: string) => events.push(name) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events).toContain('split-disk-placement');
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
