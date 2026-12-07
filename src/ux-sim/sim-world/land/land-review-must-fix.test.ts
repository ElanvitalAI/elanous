import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './land-review-must-fix.js';
import type { SimWorldScenarioContext } from '../types.js';

test('shared review admission resolves eight repeated functional refusals and preserves security holds', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-review-must-fix-'));
  const events: string[] = [];
  try {
    const ctx = { universeRoot, recorder: { event: (name: string) => events.push(name) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual(Array(8).fill('land.review-admission'));
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
