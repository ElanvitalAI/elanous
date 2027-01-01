import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('registered side-stop scene verifies product outcomes through both simulation engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'winmac-side-stop-sim-'));
  try {
    const result = await runSimWorlds({
      worldId: 'desktop', only: 'WINMAC-SIDE-STOP-OUTCOMES',
      stateRoot, runId: 'side-stop', seed: 1, engine: 'both', isolate: 'inline',
      expectFile: resolve('src/ux-sim/worlds/expect/desktop/winmac-side-stop-outcomes.json'),
      expectBaseFile: null,
    });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'],
      ['graph', 'green', 'pass', 'pass'],
    ]);
    for (const row of result.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(events.filter(event => event.kind === 'desktop.side-stop-outcomes').map(event => event.data))
        .toEqual([{ verified: true }]);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
