import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './a-taken-back-security-change-still-has-its-card.js';
import type { SimWorldScenarioContext } from '../types.js';

test('reverted security changes retain their card and the safe prefix can go', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'security-revert-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60000);
