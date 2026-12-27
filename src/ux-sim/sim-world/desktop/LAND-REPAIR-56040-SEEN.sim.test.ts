import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('inserted side answer survives reload, side question stays out of conversation list, and UI uses screen language', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-56040-'));
  try {
    const result = await runSimWorlds({
      worldId: 'desktop', only: 'LAND-REPAIR-56040-SEEN', stateRoot, runId: 'land-repair-56040', engine: 'legacy', seed: 1,   // in a process of its own: the page it loads keeps what it saw of the window, and the chat's own tests run after it
      expectBaseFile: join(import.meta.dir, '../../worlds/expect/desktop/LAND-REPAIR-56040-SEEN.json'),
    });
    expect(result.scenarios.map((row) => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 30_000);
