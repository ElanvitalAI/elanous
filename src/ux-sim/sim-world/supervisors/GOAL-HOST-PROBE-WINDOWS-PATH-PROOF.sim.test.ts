import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-HOST-PROBE-WINDOWS-PATH-PROOF.js';

test(simWorldScenarios[0]!.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'windows-lease-'));
  try {
    const ctx = { universeRoot, seed: 7, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
