import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-50856-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('Windows office and train admission require a current-head receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-50856-'));
  try {
    expect(await simWorldScenarios[0]!.run({ seed: 1, universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
