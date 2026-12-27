import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('a first booking line reaches a working page and the owner list', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'first-line-booking-test-'));
  try {
    const result = await runSimWorlds({
      worldId: 'desktop', only: 'FIRST-LINE-MAKES-A-WORKING-BOOKING-PAGE', stateRoot, runId: 'first-line-booking',
      engine: 'legacy', seed: 1, isolate: 'inline',
      expectBaseFile: join(import.meta.dir, '../../worlds/expect/desktop/first-line-makes-a-working-booking-page.json'),
    });
    expect(result.scenarios.map((row) => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 60_000);
