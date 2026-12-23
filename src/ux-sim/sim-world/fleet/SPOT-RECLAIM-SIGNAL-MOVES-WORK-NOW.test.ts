import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './SPOT-RECLAIM-SIGNAL-MOVES-WORK-NOW.js';

test('the work of a leaving server goes on elsewhere at once, and only once', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'reclaimed-'));
  try {
    const ctx = { universeRoot, recorder: { event: () => {}, step: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 300_000); // 출처: 13 cases of 3 to 5 s, 70 s on a loaded server (12-23)
