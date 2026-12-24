import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './SESSION-LOCK-OUTLIVES-RESTART.js';
import { simWorldScenarios as leakScenarios } from './SESSION-LOCK-OWN-LEAK.js';

test('restart scene', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'lock-restart-scene-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 20_000);

test('own-leak scene', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'lock-leak-scene-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await leakScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
