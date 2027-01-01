import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './RECIPE-FRICTION-REACHES-THE-BOARD.js';
import type { SimWorldScenarioContext } from '../types.js';
test('browser friction reaches the board on the next existing pass', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'friction-board-'));
  try {
    const ctx = { seed: 1, universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120000);
