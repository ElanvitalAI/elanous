import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './goal-land-repair-56525-proof.js';
import { simWorldScenarios as spent } from './spent-seat-stays-spent.js';
import type { SimWorldScenarioContext } from '../types.js';

test('spent seats preserve closed-code refusals through store and relay', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-56525-'));
  try {
    const ctx = { universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(await spent[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
