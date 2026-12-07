import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('the disk recovery scene proves evidence and injected failures through both SimKit engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-minih-disk-enospc-'));
  try {
    const result = await runSimWorlds({
      worldId: 'ops', seed: 1, engine: 'both', only: 'MINIH-DISK-ENOSPC',
      stateRoot: root, runId: 'minih-disk-enospc', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
