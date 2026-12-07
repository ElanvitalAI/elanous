import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('the ACP upgrade scene proves v2 and v1 fallback through both SimKit engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-acp-sdk-upgrade-'));
  try {
    const result = await runSimWorlds({
      worldId: 'ops', seed: 1, engine: 'both', only: 'ACP-SDK-UPGRADE-V2',
      stateRoot: root, runId: 'acp-sdk-upgrade', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
