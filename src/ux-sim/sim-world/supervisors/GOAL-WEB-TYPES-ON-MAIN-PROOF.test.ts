import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './web-types-on-main.js';

test('SimKit scene supervisors/WEB-TYPES-ON-MAIN passes twice in the same folder', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'web-types-on-main-'));
  const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  try {
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
