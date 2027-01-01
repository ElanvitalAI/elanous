import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { runSimWorlds } from '../kernel.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const id = 'HOST-WELCOMES-ON-ALL-SCREENS';
const modulePath = 'src/ux-sim/sim-world/supervisors/host-welcomes-on-all-screens.ts';
const packPath = 'src/ux-sim/worlds/packs/supervisors/host-welcomes-on-all-screens.yaml';
const expectPath = 'src/ux-sim/worlds/expect/supervisors/host-welcomes-on-all-screens.json';

test('supervisors/HOST-WELCOMES-ON-ALL-SCREENS registers its module path and loads scenario', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const pack = parseYaml(readFileSync(join(root, packPath), 'utf8')) as {
    schema?: number;
    world?: string;
    scenarios?: { id?: string; module?: string }[];
  };
  expect(pack).toEqual({
    schema: 1,
    world: 'supervisors',
    scenarios: [{ id, module: modulePath }],
  });

  const supervisorFiles = readdirSync(join(root, 'src/ux-sim/sim-world/supervisors'));
  expect(supervisorFiles.filter((name) => name.toLowerCase() === 'host-welcomes-on-all-screens.ts')).toEqual(['host-welcomes-on-all-screens.ts']);

  const expectDoc = JSON.parse(readFileSync(join(root, expectPath), 'utf8')) as {
    entries?: Record<string, { expect?: string }>;
  };
  expect(expectDoc.entries?.[`supervisors/${id}`]?.expect).toBe('green');

  const loaded = await import(pathToFileURL(resolve(root, modulePath)).href) as {
    simWorldScenarios?: readonly SimWorldScenario[];
  };
  expect(loaded.simWorldScenarios?.map((s) => s.id)).toEqual([id]);

  const tmp = tmpdir();
  const universeRoot = mkdtempSync(join(isInsideOpsRoot(tmp) ? '/tmp' : tmp, 'sim-host-welcomes-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = {
      world: 'supervisors',
      scenarioId: id,
      seed: 1,
      engine: 'graph',
      universeRoot,
      readProduct: (rel: string) => readFileSync(join(root, rel), 'utf8'),
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const result = await loaded.simWorldScenarios![0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);

test('missing or unresolvable supervisor scenario module path fails explicitly', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const tmp = tmpdir();
  const base = mkdtempSync(join(isInsideOpsRoot(tmp) ? '/tmp' : tmp, 'sim-missing-module-'));
  const packRoot = join(base, 'worlds');
  const stateRoot = join(base, 'state');
  try {
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(join(packRoot, 'packs/supervisors'), { recursive: true });
    mkdirSync(join(packRoot, 'expect/supervisors'), { recursive: true });
    writeFileSync(
      join(packRoot, 'packs/supervisors/missing-scenario.yaml'),
      'schema: 1\nworld: supervisors\nscenarios:\n  - id: MISSING-SCENARIO\n    module: src/ux-sim/sim-world/supervisors/DOES-NOT-EXIST.ts\n',
    );
    writeFileSync(
      join(packRoot, 'expect/supervisors/missing-scenario.json'),
      JSON.stringify({ schema: 1, entries: { 'supervisors/MISSING-SCENARIO': { expect: 'green', reason: 'test missing module failure', greenSince: '2026-12-31' } } }),
    );
    const summary = await runSimWorlds({
      packRoot,
      sourceRoot: root,
      stateRoot,
      runId: 'missing-module-check',
      worldId: 'supervisors',
      only: 'MISSING-SCENARIO',
      seed: 1,
      engine: 'graph',
      expectBaseFile: null,
    });
    expect(summary.ok).toBe(false);
    expect(summary.scenarios.length).toBe(1);
    expect(summary.scenarios[0]!.verdict).toBe('infra-error');
    expect(summary.scenarios[0]!.diffFirstLine ?? '').toContain('module load failed');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}, 60_000);
