import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './elanous-browser-popout.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

test('elan-organ/ELANOUS-BROWSER-POPOUT sim scene runs green and matches its pack + expect files', async () => {
  const packYaml = readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/elan-organ/elanous-browser-popout.yaml'), 'utf8');
  const expectJson = JSON.parse(readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/elan-organ/elanous-browser-popout.json'), 'utf8')) as {
    entries?: Record<string, { expect?: string }>;
  };
  expect(packYaml).toContain('id: ELANOUS-BROWSER-POPOUT');
  expect(packYaml).toContain('module: src/ux-sim/sim-world/elan-organ/elanous-browser-popout.ts');
  expect(expectJson.entries?.['elan-organ/ELANOUS-BROWSER-POPOUT']?.expect).toBe('green');

  const universeRoot = mkdtempSync(join(tmpdir(), 'elan-organ-browser-popout-'));
  const worldStateRoot = mkdtempSync(join(tmpdir(), 'elan-organ-browser-popout-world-'));
  const events: Array<{ name: string; data: unknown }> = [];
  const steps: string[] = [];
  try {
    const outcome = await simWorldScenarios[0]!.run({
      scenarioId: 'ELANOUS-BROWSER-POPOUT',
      universeRoot,
      recorder: {
        step: (name: string) => steps.push(name),
        event: (name: string, data: unknown) => events.push({ name, data }),
      },
    } as never);
    if (!outcome.ok) console.log((outcome as { diff?: string }).diff);
    expect(outcome).toEqual({ ok: true });
    expect(steps).toEqual(['desktop-scenario', 'popout-and-dock-return', 'agent-and-display-restore']);
    expect(events.filter((e) => e.name === 'elan-organ.popout.check').length).toBe(9);

    const worldResult = await runSimWorlds({
      worldId: 'elan-organ',
      only: 'ELANOUS-BROWSER-POPOUT',
      engine: 'both',
      seed: 1,
      runId: 'browser-popout',
      stateRoot: worldStateRoot,
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(worldResult.scenarios.map((row) => [row.scenario, row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['ELANOUS-BROWSER-POPOUT', 'legacy', 'pass', null],
      ['ELANOUS-BROWSER-POPOUT', 'graph', 'pass', null],
    ]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
    rmSync(worldStateRoot, { recursive: true, force: true });
  }
});
