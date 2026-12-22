import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './MAIN-RED-BEFORE-ROSTER.js';

test('a red main goes before a full roster, and a full running limit lets the roster move', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'red-first-'));
  try {
    const ctx = { universeRoot, seed: 1, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
