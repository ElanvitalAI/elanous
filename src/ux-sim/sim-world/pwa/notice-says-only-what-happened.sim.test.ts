import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './notice-says-only-what-happened.js';

test('NOTICE-SAYS-ONLY-WHAT-HAPPENED', async () => {
  const root = mkdtempSync(join(tmpdir(), 'notice-says-'));
  try {
    const ctx = { universeRoot: root, random: Math.random, recorder: { event: () => undefined } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
