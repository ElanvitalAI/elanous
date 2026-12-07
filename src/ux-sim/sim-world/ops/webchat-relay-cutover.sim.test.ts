import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { runSimWorlds } from '../kernel.js';

test('WEBCHAT-RELAY-TO-USER-OPS disposal gate done-when', async () => {
  const stateRoot = mkdtempSync(`${tmpdir()}/sim-webchat-cutover-`);
  try {
    const result = await runSimWorlds({
      worldId: 'ops', only: 'WEBCHAT-RELAY-TO-USER-OPS', seed: 1, engine: 'legacy',
      stateRoot, runId: 'webchat-cutover', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.scenario, row.verdict])).toEqual([
      ['WEBCHAT-RELAY-TO-USER-OPS', 'pass'],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 30_000);
