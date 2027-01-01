import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './agents-page-hides-headquarters-staff.js';

const id = 'AGENTS-PAGE-HIDES-HEADQUARTERS-STAFF';
const modulePath = 'src/ux-sim/sim-world/desktop/agents-page-hides-headquarters-staff.ts';
const packPath = 'src/ux-sim/worlds/packs/desktop/agents-page-hides-headquarters-staff.yaml';
const expectPath = 'src/ux-sim/worlds/expect/desktop/agents-page-hides-headquarters-staff.json';

test('Agents page hides headquarters staff scene is registered and passes on both engines with two seeds', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  expect(Bun.YAML.parse(readFileSync(packPath, 'utf8'))).toEqual({ schema: 1, world: 'desktop', scenarios: [{ id, module: modulePath }] });
  expect(JSON.parse(readFileSync(expectPath, 'utf8')).entries[`desktop/${id}`].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'agents-hides-hq-staff-'));
  try {
    for (const seed of [1, 2] as const) {
      const result = await runSimWorlds({
        worldId: 'desktop',
        seed,
        engine: 'both',
        only: id,
        stateRoot: join(root, `seed-${seed}`),
        runId: `agents-hides-hq-staff-seed-${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
      expect(result.ok).toBe(true);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 240000);
