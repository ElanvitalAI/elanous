import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

const id = 'GOAL-FU-MAIN-5155979F7F68B3441FD6-PROOF';
test('recorded judge scene passes and removing its fixture repair reproduces the refusal', async () => {
  expect(Bun.YAML.parse(readFileSync(`src/ux-sim/worlds/packs/supervisors/${id}.yaml`, 'utf8'))).toEqual({
    schema: 1, world: 'supervisors', scenarios: [{ id, module: `src/ux-sim/sim-world/supervisors/${id}.ts` }],
  });
  expect(JSON.parse(readFileSync(`src/ux-sim/worlds/expect/supervisors/${id}.json`, 'utf8')).entries[`supervisors/${id}`].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'judge-read-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: id, seed: 1, engine: 'both', stateRoot: root, runId: 'judge-read-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
