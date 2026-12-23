import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('the legacy log retention scene passes through both SimKit engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-config-to-defaults-log-retention-'));
  try {
    const result = await runSimWorlds({
      worldId: 'ops', seed: 1, engine: 'both', only: 'CONFIG-TO-DEFAULTS-LOG-RETENTION',
      stateRoot: root, runId: 'config-to-defaults-log-retention', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
