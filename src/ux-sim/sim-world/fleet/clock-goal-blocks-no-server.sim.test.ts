import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { simWorldScenarios } from './clock-goal-blocks-no-server.js';
import type { SimWorldScenarioContext } from '../types.js';

test('fleet/CLOCK-GOAL-BLOCKS-NO-SERVER', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'clock-goal-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {}, step() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
