import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('the registered scene runs the production default research regression', async () => {
  const root = mkdtempSync(join(tmpdir(), 'research-turn-scene-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', only: 'FU-MAIN-45D829F90ED83EF5ED13-REST-REMAINING',
      seed: 1, engine: 'legacy', runId: 'proof', stateRoot: root, isolate: 'inline',
      expectFile: join(process.cwd(), 'src/ux-sim/worlds/expect/supervisors/fu-main-45d829f90ed83ef5ed13-rest-remaining.json'),
      expectBaseFile: null,
    });
    expect(result.scenarios).toMatchObject([{ expected: 'green', actual: 'pass', verdict: 'pass' }]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 150_000);
