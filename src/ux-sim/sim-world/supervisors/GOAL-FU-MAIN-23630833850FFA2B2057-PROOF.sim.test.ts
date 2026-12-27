import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

const id = 'GOAL-FU-MAIN-23630833850FFA2B2057-PROOF';

test('registered recovery scene runs the recorded relay quota scene', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fu-main-236308-proof-'));
  try {
    const expected = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/supervisors', `${id}.json`), 'utf8'));
    expect(expected.entries[`supervisors/${id}`].expect).toBe('green');
    const result = await runSimWorlds({ worldId: 'supervisors', only: id, seed: 1, engine: 'both', stateRoot: root, runId: id, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 360_000);
