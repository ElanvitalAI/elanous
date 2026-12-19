import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { debug } from '../../../debug/log.js';
import { scene } from './GOAL-SEAT-MODEL-CELL-TIER-OVERRIDE-COORD-PROOF.js';

test('coordinator model survives a stale easy claim, turn hooks and process restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'coord-restart-'));
  const log = spyOn(debug, 'log');
  try {
    const expected = await scene(root);
    expect(log.mock.calls.filter(([, event]) => event === 'coord-directive-ignored')).toHaveLength(1);
    const module = join(import.meta.dir, 'GOAL-SEAT-MODEL-CELL-TIER-OVERRIDE-COORD-PROOF.ts');
    const child = Bun.spawnSync([process.execPath, '-e',
      `import { turn } from ${JSON.stringify(module)}; console.log(JSON.stringify(await turn(${JSON.stringify(root)})))`]);
    expect(child.stderr.toString()).toBe('');
    expect(child.exitCode).toBe(0);
    expect(JSON.parse(child.stdout.toString())).toEqual(expected);
  } finally {
    log.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
