import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

const id = 'READY-HEAD-ALWAYS-HAS-A-CHECK-REST-C1';
test('both merged land scene paths pass through the registered pack', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ready-head-repair-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'ready-head-repair', worldId: 'land', only: id, seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    const row = JSON.parse(readFileSync(join(import.meta.dir, 'worlds/expect/land/ready-head-always-has-a-check-rest-c1.json'), 'utf8'));
    expect(row.entries['land/READY-HEAD-ALWAYS-HAS-A-CHECK-REST-C1'].expect).toBe('green');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
