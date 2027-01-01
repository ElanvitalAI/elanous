import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('host literal scene runs in both SimKit engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'host-literal-scene-'));
  try {
    const result = await runSimWorlds({ stateRoot, runId: 'host-literal-scene', worldId: 'supervisors',
      only: 'HOST-LITERAL-COUNT-METRIC-REST-E1', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'], ['graph', 'green', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 240000);
