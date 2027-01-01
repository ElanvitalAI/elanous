import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-62461-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('both canary roots and placement survive the conflict repair', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-repair-62461-'));
  try {
    const events: string[] = [];
    const context = { universeRoot, seed: 1, engine: 'legacy', recorder: { event(name: string) { events.push(name); } } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(context)).toEqual({ ok: true });
    expect(events).toContain('canary-probe-gate-placement');
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
