import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('named browser account boxes stay consistent across the real doors', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'browser-account-boxes-rest-c4-'));
  try {
    const result = await runSimWorlds({
      worldId: 'browser',
      only: 'BROWSER-ACCOUNT-BOXES-REST-C4',
      seed: 1,
      engine: 'both',
      runId: 'browser-account-boxes-rest-c4-proof',
      stateRoot,
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null],
      ['graph', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 240000);
