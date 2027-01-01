import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './share-sheet-takes-place-person-date-c1.js';
import type { SimWorldScenarioContext } from '../types.js';

const id = 'SHARE-SHEET-TAKES-PLACE-PERSON-DATE-C1';
const pack = 'src/ux-sim/worlds/packs/nexus/share-sheet-takes-place-person-date-c1.yaml';
const expectation = 'src/ux-sim/worlds/expect/nexus/share-sheet-takes-place-person-date-c1.json';

describe('share sheet scene', () => {
  test('pack and expectation register the executable scene', () => {
    const config = Bun.YAML.parse(readFileSync(pack, 'utf8')) as { world: string; scenarios: { id: string; module: string }[] };
    const expected = JSON.parse(readFileSync(expectation, 'utf8'));
    expect(config.world).toBe('nexus');
    expect(config.scenarios).toContainEqual({ id, module: 'src/ux-sim/sim-world/nexus/share-sheet-takes-place-person-date-c1.ts' });
    expect(expected.entries[`nexus/${id}`].expect).toBe('green');
    expect(simWorldScenarios.map((scene) => scene.id)).toContain(id);
  });

  test('scene exercises the share endpoint and rendered cards', async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'share-scene-'));
    try {
      const scene = simWorldScenarios.find((candidate) => candidate.id === id)!;
      const outcome = await scene.run({ universeRoot, engine: 'legacy', seed: 1 } as SimWorldScenarioContext);
      expect(outcome).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  });
});
