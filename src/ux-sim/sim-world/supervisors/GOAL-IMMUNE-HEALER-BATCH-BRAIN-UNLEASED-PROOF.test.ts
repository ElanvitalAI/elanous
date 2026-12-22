import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-IMMUNE-HEALER-BATCH-BRAIN-UNLEASED-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('chaos unleased batch supplies one replacement brain and refuses exhausted supply', async () => {
  const root = mkdtempSync(join(tmpdir(), 'batch-brain-proof-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
