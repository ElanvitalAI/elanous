import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GREEN-SPOT-BACKOFF-THROUGH-THE-LIFECYCLE.js';
import type { SimWorldScenarioContext } from '../types.js';

test('the actual lifecycle returns failed and clean spots', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'lifecycle-backoff-'));
  try {
    const ctx = { universeRoot, recorder: { event: () => {}, step: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
