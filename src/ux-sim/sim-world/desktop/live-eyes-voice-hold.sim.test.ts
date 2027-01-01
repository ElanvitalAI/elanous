import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './live-eyes-voice-hold';
import type { SimWorldScenarioContext } from '../types';

test('voice hold scene uses the live talk path', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'voice-hold-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, seed: 1, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 10000);
