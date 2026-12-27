import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { simWorldScenarios } from './CLEAN-SWITCH-STOPS-EVERY-DOOR.js';
import type { SimWorldScenarioContext } from '../types.js';

test('the switch guards every door in a synthetic universe', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'clean-switch-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
