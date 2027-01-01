import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldRecorder } from '../types.js';
import { simWorldScenarios } from './goal-fu-main-01b4915d84c124352668-proof.js';

test('GOAL-FU-MAIN-01B4915D84C124352668-PROOF', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'daily-win-proof-'));
  try {
    expect(await simWorldScenarios[0]!.run({
      world: 'supervisors', scenarioId: 'GOAL-FU-MAIN-01B4915D84C124352668-PROOF', engine: 'legacy', seed: 1,
      universeRoot, random: () => 0, device() { throw new Error('Unexpected device'); },
      recorder: { event() {}, step() {} } as unknown as SimWorldRecorder,
      readProduct() { throw new Error('Unexpected product read'); },
    })).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
