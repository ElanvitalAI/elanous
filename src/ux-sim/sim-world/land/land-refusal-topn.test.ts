import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './land-refusal-topn.js';
import type { SimWorldScenarioContext } from '../types.js';

test('scene checks the real land refusal and the three supervision ledger rows', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-refusal-topn-'));
  const events: string[] = [];
  try {
    const ctx = { universeRoot, recorder: { event: (name: string) => events.push(name) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual(['land-refusal-reason', 'refusal-ledger']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
