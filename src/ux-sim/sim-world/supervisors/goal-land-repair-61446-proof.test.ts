import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-land-repair-61446-proof.js';

test('wake readbacks and structured ownerless handling coexist through product paths', async () => {
  const row = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/supervisors/goal-land-repair-61446-proof.json'), 'utf8'));
  expect(row.entries['supervisors/GOAL-LAND-REPAIR-61446-PROOF'].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-61446-'));
  const events: string[] = [];
  try {
    const ctx = { universeRoot, readProduct: () => {}, recorder: { event: (kind: string) => events.push(kind) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toContain('c1.wake-readback');
    expect(events).toContain('c1.wake-handling');
    expect(events).toContain('e1.existing-liaison');
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
