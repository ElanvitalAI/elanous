import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2]) test(`a round survives busy neighbours, seed ${seed}`, async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'judge-busy-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds'), id = 'JUDGE-ROUND-SURVIVES-BUSY-NEIGHBOURS';
    const result = await runSimWorlds({ worldId: 'supervisors', seed, engine: 'legacy', only: id, expectBaseFile: null,
      runId: `${id}-${seed}`, stateRoot, packRoot, expectFile: join(packRoot, 'sim-world-expect.json'), isolate: 'inline' });
    expect(result.scenarios.map(({ scenario, expected, actual, verdict, diffFirstLine }) => [scenario, expected, actual, verdict, diffFirstLine]))
      .toEqual([[id, 'green', 'pass', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 150_000);
