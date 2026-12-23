import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './hq-push-check-missing.js';
import type { SimWorldScenarioContext } from '../types.js';

test('HQ scene uses real Git to transfer gate refs and push checked heads', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'hq-scene-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
