import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './rail-park-fleet-pin.js';
import type { SimWorldScenarioContext } from '../types.js';

test('batch start version stays pinned through local spawn and remote adapter after current moves', async () => {
  const scene = simWorldScenarios[0]!;
  const universeRoot = mkdtempSync(join(tmpdir(), 'rail-park-fleet-pin-'));
  try {
    const ctx = {
      universeRoot,
      recorder: { event() {} },
    } as unknown as SimWorldScenarioContext;
    expect(await scene.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
