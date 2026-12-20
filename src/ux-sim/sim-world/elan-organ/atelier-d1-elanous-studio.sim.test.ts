import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './atelier-d1-elanous-studio.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

test('elan-organ/ELAN-ORGAN-ATELIER-D1-ELANOUS-STUDIO sim scene runs green and matches its pack + expect files', async () => {
  const packYaml = readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/elan-organ/atelier-d1-elanous-studio.yaml'), 'utf8');
  const expectJson = JSON.parse(readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/elan-organ/atelier-d1-elanous-studio.json'), 'utf8')) as {
    entries?: Record<string, { expect?: string }>;
  };
  expect(packYaml).toContain('id: ELAN-ORGAN-ATELIER-D1-ELANOUS-STUDIO');
  expect(packYaml).toContain('module: src/ux-sim/sim-world/elan-organ/atelier-d1-elanous-studio.ts');
  expect(expectJson.entries?.['elan-organ/ELAN-ORGAN-ATELIER-D1-ELANOUS-STUDIO']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['ELAN-ORGAN-ATELIER-D1-ELANOUS-STUDIO']);

  const universeRoot = mkdtempSync(join(tmpdir(), 'elan-organ-atelier-studio-'));
  const worldStateRoot = mkdtempSync(join(tmpdir(), 'elan-organ-atelier-studio-world-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const outcome = await simWorldScenarios[0]!.run({
      scenarioId: 'ELAN-ORGAN-ATELIER-D1-ELANOUS-STUDIO',
      universeRoot,
      recorder: {
        step: () => {},
        event: (name: string, data: unknown) => events.push({ name, data }),
      },
    } as never);
    if (!outcome.ok) console.log((outcome as { diff?: string }).diff);
    expect(outcome).toEqual({ ok: true });
    expect(events.filter((e) => e.name === 'desktop.check')).toHaveLength(2);

    const worldResult = await runSimWorlds({
      worldId: 'elan-organ',
      only: 'ELAN-ORGAN-ATELIER-D1-ELANOUS-STUDIO',
      engine: 'both',
      seed: 1,
      runId: 'atelier-d1-elanous-studio',
      stateRoot: worldStateRoot,
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(worldResult.scenarios.map((row) => [row.scenario, row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['ELAN-ORGAN-ATELIER-D1-ELANOUS-STUDIO', 'legacy', 'pass', null],
      ['ELAN-ORGAN-ATELIER-D1-ELANOUS-STUDIO', 'graph', 'pass', null],
    ]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
    rmSync(worldStateRoot, { recursive: true, force: true });
  }
});
