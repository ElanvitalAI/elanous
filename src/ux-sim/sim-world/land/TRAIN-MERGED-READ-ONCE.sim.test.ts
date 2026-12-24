import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './TRAIN-MERGED-READ-ONCE.js';

test('land/TRAIN-MERGED-READ-ONCE: a landed PR is asked once, also after a restart', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-merged-read-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: () => undefined } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
