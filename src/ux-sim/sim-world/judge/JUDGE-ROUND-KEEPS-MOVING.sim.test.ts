import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('judge world registers JUDGE-ROUND-KEEPS-MOVING', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'judge-round-moving-world-'));
  try {
    const packRoot = join(import.meta.dir, '../../worlds');
    const result = await runSimWorlds({ worldId: 'judge', seed: 1, engine: 'legacy', only: 'JUDGE-ROUND-KEEPS-MOVING', expectBaseFile: null, runId: 'JUDGE-ROUND-KEEPS-MOVING-judge-1', stateRoot, packRoot, expectFile: join(packRoot, 'sim-world-expect.json'), isolate: 'inline' });
    expect(result.ok).toBe(true);
    expect(result.scenarios[0]?.scenario).toBe('JUDGE-ROUND-KEEPS-MOVING');
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 60_000);
