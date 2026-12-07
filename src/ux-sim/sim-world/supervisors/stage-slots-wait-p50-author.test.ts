import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './stage-slots-wait-p50-author.js';

test('the authoring consumer uses the cap published by the stage-slot allocator', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'stage-slots-author-'));
  try {
    const ctx = { universeRoot, recorder: { event: () => undefined } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
