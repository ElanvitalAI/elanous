import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './live-eyes-waits-for-a-pause.js';

test('completed work is shown immediately and announced once after speech', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'live-work-pause-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, seed: 1, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30_000);
