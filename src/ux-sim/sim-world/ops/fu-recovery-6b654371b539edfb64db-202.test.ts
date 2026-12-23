import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './fu-recovery-6b654371b539edfb64db-202.js';
import type { SimWorldScenarioContext } from '../types.js';

test('retry preserves the pin and harvests an open PR but missing failure evidence stays red', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fu-recovery-'));
  try {
    const ctx = { universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: false, diff: 'Original failure record unavailable: root cause and regression cannot be established' });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
