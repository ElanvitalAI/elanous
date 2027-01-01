import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './GOAL-FU-MAIN-3E555C69D081906B254C-PROOF.js';

const id = 'GOAL-FU-MAIN-3E555C69D081906B254C-PROOF';

test('registered recovery scene passes on both engines and checks pack and expect registration', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fu-main-3e55-proof-'));
  try {
    const pack = readFileSync(join(import.meta.dir, '../../worlds/packs/supervisors', `${id}.yaml`), 'utf8');
    const expected = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/supervisors', `${id}.json`), 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(pack).toContain(`id: ${id}`);
    expect(expected.entries[`supervisors/${id}`]?.expect).toBe('green');
    expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
    const result = await runSimWorlds({ worldId: 'supervisors', only: id, seed: 1, engine: 'both', stateRoot: root, runId: id, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 360_000);
