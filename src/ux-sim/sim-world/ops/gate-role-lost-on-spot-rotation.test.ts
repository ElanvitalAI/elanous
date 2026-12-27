import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './gate-role-lost-on-spot-rotation.js';
import type { SimWorldScenarioContext } from '../types.js';

test('gate role survives rotation and registration failures fail closed', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'gate-role-test-'));
  try {
    const recorder = { step: () => {}, event: () => {} };
    const ctx = { universeRoot, engine: 'legacy', recorder } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
