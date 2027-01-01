import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { simWorldScenarios } from './sim-world/supervisors/host-literal-count-metric-rest-c1-rest-remaining.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('pack and expectation point at the executable supervisor scene', () => {
  const id = 'HOST-LITERAL-COUNT-METRIC-REST-C1-REST-REMAINING';
  const pack = readFileSync(join(import.meta.dir, 'worlds/packs/supervisors/host-literal-count-metric-rest-c1-rest-remaining.yaml'), 'utf8');
  const expected = JSON.parse(readFileSync(join(import.meta.dir, 'worlds/expect/supervisors/host-literal-count-metric-rest-c1-rest-remaining.json'), 'utf8'));
  expect(pack).toContain(`id: ${id}`);
  expect(pack).toContain('module: src/ux-sim/sim-world/supervisors/host-literal-count-metric-rest-c1-rest-remaining.ts');
  expect(simWorldScenarios.map(scene => scene.id)).toContain(id);
  expect(expected.entries[`supervisors/${id}`].expect).toBe('green');
});

test('live registry metric scene runs through both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'host-literal-remaining-'));
  try {
    const result = await runSimWorlds({ stateRoot, runId: 'host-literal-remaining', worldId: 'supervisors',
      only: 'HOST-LITERAL-COUNT-METRIC-REST-C1-REST-REMAINING', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'], ['graph', 'green', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 240000);
