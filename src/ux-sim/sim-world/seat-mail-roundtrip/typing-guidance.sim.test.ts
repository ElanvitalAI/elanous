import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('MSG-WAKE-TRY-TYPING-FALSE-BLOCK passes the seat mail scene on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'wake-typing-'));
  try {
    const result = await runSimWorlds({
      worldId: 'seat-mail-roundtrip', seed: 1, engine: 'both',
      only: 'MSG-WAKE-TRY-TYPING-FALSE-BLOCK', stateRoot,
      runId: 'typing-guidance', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map((scenario) => [scenario.verdict, scenario.diffFirstLine])).toEqual([
      ['pass', null], ['pass', null],
    ]);
    expect(result.counts.pass).toBe(2);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
