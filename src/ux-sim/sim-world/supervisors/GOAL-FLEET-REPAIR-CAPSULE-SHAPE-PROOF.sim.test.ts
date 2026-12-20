import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FLEET-REPAIR-CAPSULE-SHAPE-PROOF.js';

test('fleet receipt respects difficulty, usage and explicit brains', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fleet-shape-'));
  const events: unknown[] = [];
  try {
    const ctx = { universeRoot, recorder: { event: (_: string, data: unknown) => events.push(data) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toContainEqual(expect.objectContaining({ tierOff: 'RED' }));
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
