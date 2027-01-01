import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { simWorldScenarios } from './sim-world/supervisors/cause-elsewhere-e5bc2b767b.js';

const id = 'CAUSE-ELSEWHERE-E5BC2B767B';

test('context parity repair runs through the supervisors world on both engines', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  expect(Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/cause-elsewhere-e5bc2b767b.yaml', 'utf8'))).toEqual({
    schema: 1,
    world: 'supervisors',
    scenarios: [{ id, module: 'src/ux-sim/sim-world/supervisors/cause-elsewhere-e5bc2b767b.ts' }],
  });
  const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/cause-elsewhere-e5bc2b767b.json', 'utf8'));
  expect(table.entries[`supervisors/${id}`].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'cause-elsewhere-e5bc2b767b-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      seed: 1,
      engine: 'both',
      only: id,
      stateRoot: root,
      runId: 'cause-elsewhere-e5bc2b767b',
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null, null],
      ['graph', 'pass', null, null],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  // source: #65363
}, 120_000);
