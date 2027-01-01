import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './JUDGE-FINDING-LATER-REPAIR.js';
import type { SimWorldScenarioContext } from '../types.js';

test('later repair refuses an unknown actual reviewer without weakening existing proof checks', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'later-repair-test-'));
  try {
    const ctx = { universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 30000);
