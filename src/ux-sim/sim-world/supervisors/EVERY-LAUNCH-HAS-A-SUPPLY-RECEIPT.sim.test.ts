import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './EVERY-LAUNCH-HAS-A-SUPPLY-RECEIPT.js';

test('every fleet and goal-flow launch has a receipt or an outage record', async () => {
  const root = mkdtempSync(join(tmpdir(), 'supply-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot: root, seed: 1, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
