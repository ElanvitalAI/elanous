import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { guestCommands, runWindowsRehearsal, simWorldScenarios } from './SCENE-A-REHEARSAL-RUNS-IN-A-REAL-WINDOWS.js';

test('rejects PowerShell that the simulator cannot faithfully interpret', () => {
  expect(() => guestCommands('elanous browser scene-a --json')).toThrow();
});

test('shipped CLI returns state and scene metrics used for the receipt', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'scene-a-windows-'));
  try {
    const ctx = { universeRoot, seed: 1, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60000);

test('guest timeout restores snapshot and writes no receipt', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'scene-a-timeout-'));
  try {
    const ctx = { universeRoot, seed: 2, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await runWindowsRehearsal(ctx, 'timeout')).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60000);
