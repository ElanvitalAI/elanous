import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('changed-tsc proof is registered and passes on both engines', async () => {
  const id = 'GOAL-FU-MAIN-3DCF75829036DA1DE087-PROOF';
  const root = resolve(import.meta.dir, '../../../..');
  const packRoot = resolve(import.meta.dir, '../../worlds');
  expect(readFileSync(join(root, `src/ux-sim/worlds/packs/supervisors/${id}.yaml`), 'utf8')).toContain(`id: ${id}`);
  const table = JSON.parse(readFileSync(join(root, `src/ux-sim/worlds/expect/supervisors/${id}.json`), 'utf8'));
  expect(table.entries[`supervisors/${id}`].expect).toBe('green');
  const stateRoot = mkdtempSync(join(tmpdir(), 'recovery-world-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      seed: 2,
      engine: 'both',
      only: id,
      expectBaseFile: null,
      runId: id,
      stateRoot,
      packRoot,
      expectFile: join(packRoot, `expect/supervisors/${id}.json`),
      isolate: 'inline',
    });
    expect(result.scenarios.map((s) => [s.engine, s.actual, s.verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 180_000);
