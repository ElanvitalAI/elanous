import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './land-repair-62982-c2.js';

test('empty-analysis proof scene remains green when the same universe is replayed', async () => {
  const universeRoot = mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'land-repair-62982-c2-'));
  const context = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  try {
    expect(await simWorldScenarios[0]!.run(context)).toEqual({ ok: true });
    expect(await simWorldScenarios[0]!.run(context)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
