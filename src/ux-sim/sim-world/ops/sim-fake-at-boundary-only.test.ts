import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { lintSimWorldYaml } from '../world-yaml-schema.js';

test('scene lint refuses internal node inputs but permits LLM boundary responses', () => {
  const world = (injection: string) => `schema: 1\nworld: example\nscenarios:\n  - id: SAMPLE\n    injections:\n      - at: +0ms\n        ${injection}\n    expect: { status: green }\n`;
  for (const injection of ['context: { observations: [] }', 'nodeInput: { verdict: pass }', 'fixture: { context.observations: [] }', 'target: context.observations']) {
    const result = lintSimWorldYaml(world(injection));
    expect(result.ok).toBe(false);
    expect(result.errors.join(' ')).toContain('direct internal node input injection');
  }
  const globalInjection = lintSimWorldYaml('schema: 1\nworld: example\ninjections:\n  - at: +0ms\n    context: { observations: [] }\nscenarios:\n  - id: SAMPLE\n    expect: { status: green }\n');
  expect(globalInjection.ok).toBe(false);
  expect(globalInjection.errors.join(' ')).toContain('injections[0].context: direct internal node input injection');
  const directWorld = lintSimWorldYaml('schema: 1\nworld: example\ncontext: { observations: [] }\nscenarios:\n  - id: SAMPLE\n    expect: { status: green }\n');
  expect(directWorld.ok).toBe(false);
  expect(directWorld.errors.join(' ')).toContain('direct internal node input injection');
  const directScene = lintSimWorldYaml('schema: 1\nworld: example\nscenarios:\n  - id: SAMPLE\n    context: { observations: [] }\n    expect: { status: green }\n');
  expect(directScene.ok).toBe(false);
  expect(directScene.errors.join(' ')).toContain('direct internal node input injection');
  const result = lintSimWorldYaml(world('llm: { response: { context: { observations: [] } } }'));
  expect(result.ok).toBe(true);
  expect(result.errors).toEqual([]);
});

test('SIM-FAKE-AT-BOUNDARY-ONLY scenes run against their expectation shard', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'boundary-scenes-'));
  try {
    const expectFile = join(SIM_WORLD_PACK_ROOT, 'expect/ops/sim-fake-at-boundary-only.json');
    const table = JSON.parse(readFileSync(expectFile, 'utf8')) as { entries: Record<string, { expect: string }> };
    for (const suffix of ['CORE', 'EDGE']) {
      const id = `SIM-FAKE-AT-BOUNDARY-ONLY-${suffix}`;
      expect(table.entries[`ops/${id}`]?.expect).toBe('green');
      const { rows } = await runSimWorldPackInProcess({ world: 'ops', only: id, runDir, seed: 1, engine: 'legacy',
        packRoot: SIM_WORLD_PACK_ROOT, expectFile, expectBaseFile: null });
      expect(rows.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
      const events = readFileSync(join(runDir, id, 'events.jsonl'), 'utf8');
      expect(events).toContain('sim.fixture.loaded');
      expect(events).toContain('sim.fixture.linted');
    }
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 60000);

let previousCwd: string | undefined;
afterEach(() => {
  if (previousCwd === undefined) return;
  process.chdir(previousCwd);
  previousCwd = undefined;
});

test('registered CORE and EDGE scenes run outside the repository working directory', async () => {
  previousCwd = process.cwd();
  const runDir = mkdtempSync(join(tmpdir(), 'boundary-external-cwd-'));
  const expectFile = join(SIM_WORLD_PACK_ROOT, 'expect/ops/sim-fake-at-boundary-only.json');
  try {
    process.chdir(runDir);
    for (const suffix of ['CORE', 'EDGE']) {
      const id = `SIM-FAKE-AT-BOUNDARY-ONLY-${suffix}`;
      const { rows } = await runSimWorldPackInProcess({ world: 'ops', only: id, runDir, seed: 1, engine: 'legacy',
        packRoot: SIM_WORLD_PACK_ROOT, expectFile, expectBaseFile: null });
      expect(rows.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
    }
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 60000);

test('SIM-FAKE-AT-BOUNDARY-ONLY scenes are registered in the ops world', () => {
  const ids = loadSimWorldPack('ops', SIM_WORLD_PACK_ROOT).scenarios.map((scene) => scene.id);
  expect(ids).toContain('SIM-FAKE-AT-BOUNDARY-ONLY-CORE');
  expect(ids).toContain('SIM-FAKE-AT-BOUNDARY-ONLY-EDGE');
});
