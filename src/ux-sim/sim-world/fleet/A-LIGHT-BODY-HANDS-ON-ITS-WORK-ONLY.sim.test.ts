import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './A-LIGHT-BODY-HANDS-ON-ITS-WORK-ONLY.js';

test('A-LIGHT-BODY-HANDS-ON-ITS-WORK-ONLY', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'hands-on-'));
  try {
    const ctx = { seed: 1, universeRoot, recorder: { event() {}, step() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
