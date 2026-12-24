import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FU-MAIN-8F5E3BFE4AB81AF19AB2-PROOF.js';

test('main-red proof executes real retry and harvest', async () => {
  const root = mkdtempSync(join(tmpdir(), 'main-red-proof-'));
  try {
    const ctx = { universeRoot: root, recorder: { event: () => undefined } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
