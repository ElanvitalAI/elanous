import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { simWorldScenarios } from './sim-world/supervisors/cause-elsewhere-3251e8165b.js';

const id = 'CAUSE-ELSEWHERE-3251E8165B';

test('cause-elsewhere proof is registered in supervisors and passes on both engines', async () => {
  expect(simWorldScenarios.map((scene) => scene.id)).toEqual([id]);
  expect(Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/cause-elsewhere-3251e8165b.yaml', 'utf8'))).toEqual({
    schema: 1,
    world: 'supervisors',
    scenarios: [{ id, module: 'src/ux-sim/sim-world/supervisors/cause-elsewhere-3251e8165b.ts' }],
  });
  const root = mkdtempSync(join(tmpdir(), 'cause-elsewhere-3251e8165b-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot: root,
      runId: 'cause-elsewhere-3251e8165b', expectBaseFile: null, isolate: 'inline' });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map((row) => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
