import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './fu-recovery-e88bb9b37048626021d8-875.js';

test('lost capsule reaches its field captain without a second recovery cell', async () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['FU-RECOVERY-E88BB9B37048626021D8-875']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'lost-capsule-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
