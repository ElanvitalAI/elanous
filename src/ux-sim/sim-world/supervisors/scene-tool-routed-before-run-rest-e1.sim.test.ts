import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

const ID = 'SCENE-TOOL-ROUTED-BEFORE-RUN-REST-E1';

test('a missing tool prevents a unique module import on repeated runs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scene-missing-tool-import-'));
  try {
    const packRoot = join(root, 'worlds');
    const module = 'src/ux-sim/sim-world/tools/unique.ts';
    const marker = join(root, 'imported');
    mkdirSync(join(packRoot, 'packs/tools'), { recursive: true });
    mkdirSync(join(root, 'src/ux-sim/sim-world/tools'), { recursive: true });
    writeFileSync(join(packRoot, 'packs/tools/unique.yaml'), `schema: 1\nworld: tools\nscenarios:\n  - { id: UNIQUE, module: ${module}, tools: [elanous-no-such-tool-57555-unique] }\n`);
    writeFileSync(join(root, module), `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'imported');\nexport const simWorldScenarios = [{ id: 'UNIQUE', title: 'unique', async run() { return { ok: true }; } }];\n`);
    const expectFile = join(root, 'expect.json');
    writeFileSync(expectFile, JSON.stringify({ schema: 1, entries: {} }));
    for (const run of ['first', 'second']) {
      const result = await runSimWorldPackInProcess({ world: 'tools', seed: 1, engine: 'legacy', only: null, runDir: join(root, run), packRoot, expectFile, expectBaseFile: null, sourceRoot: root });
      expect(result.rows).toHaveLength(1);
      expect(result.rows[0]).toMatchObject({ actual: 'infra-error', diffFirstLine: 'tool missing: elanous-no-such-tool-57555-unique' });
      expect(existsSync(marker)).toBe(false);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('routed-before-run E1 runs the shipped scene through the kernel', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'scene-tool-routed-before-run-e1-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors',
      seed: 1,
      engine: 'legacy',
      only: ID,
      runDir,
      packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/scene-tool-routed-before-run-rest-e1.json'),
      expectBaseFile: null,
    });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ scenario: ID, actual: 'pass', verdict: 'pass', diffFirstLine: null });
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 120_000);

test('the shipped routed-before-run scene keeps its tool gate on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'scene-tool-routed-before-run-e1-both-'));
  try {
    const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
    expect(pack.scenarios.find(row => row.id === ID)?.tools).toEqual(['sh']);
    const result = await runSimWorldPackInProcess({
      world: 'supervisors',
      seed: 1,
      engine: 'both',
      only: ID,
      runDir,
      packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/scene-tool-routed-before-run-rest-e1.json'),
      expectBaseFile: null,
    });
    expect(result.rows).toHaveLength(2);
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 120_000);

test('missing tools are reported even when a shared scene excludes the requested engine', async () => {
  const root = mkdtempSync(join(tmpdir(), 'shared-scene-engine-'));
  try {
    const packRoot = join(root, 'worlds');
    const module = 'src/ux-sim/sim-world/tools/shared.ts';
    mkdirSync(join(packRoot, 'packs/tools'), { recursive: true });
    mkdirSync(join(root, 'src/ux-sim/sim-world/tools'), { recursive: true });
    writeFileSync(join(packRoot, 'packs/tools/shared.yaml'), `schema: 1\nworld: tools\nscenarios:\n  - { id: MISSING, module: ${module}, tools: [elanous-no-such-tool-57555] }\n  - { id: RUNNABLE, module: ${module} }\n`);
    writeFileSync(join(root, module), `export const simWorldScenarios = [
      { id: 'MISSING', title: 'missing', engines: ['graph'], async run() { return { ok: true }; } },
      { id: 'RUNNABLE', title: 'runnable', async run() { return { ok: true }; } },
    ];\n`);
    const expectFile = join(root, 'expect.json');
    writeFileSync(expectFile, JSON.stringify({ schema: 1, entries: {} }));
    const result = await runSimWorldPackInProcess({ world: 'tools', seed: 1, engine: 'legacy', only: null, runDir: join(root, 'run'), packRoot, expectFile, expectBaseFile: null, sourceRoot: root });
    expect(result.rows.find(row => row.scenario === 'MISSING')).toMatchObject({ actual: 'infra-error', diffFirstLine: 'tool missing: elanous-no-such-tool-57555' });
    expect(result.rows.find(row => row.scenario === 'RUNNABLE')).toMatchObject({ actual: 'pass' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a missing tool remains the reason when a runnable sibling cannot import their shared module', async () => {
  const root = mkdtempSync(join(tmpdir(), 'shared-scene-tool-'));
  try {
    const packRoot = join(root, 'worlds');
    const module = 'src/ux-sim/sim-world/tools/shared.ts';
    mkdirSync(join(packRoot, 'packs/tools'), { recursive: true });
    mkdirSync(join(root, 'src/ux-sim/sim-world/tools'), { recursive: true });
    writeFileSync(join(packRoot, 'packs/tools/shared.yaml'), `schema: 1\nworld: tools\nscenarios:\n  - { id: MISSING, module: ${module}, tools: [elanous-no-such-tool-57555] }\n  - { id: RUNNABLE, module: ${module} }\n`);
    writeFileSync(join(root, module), "throw new Error('shared import failed');\n");
    const expectFile = join(root, 'expect.json');
    writeFileSync(expectFile, JSON.stringify({ schema: 1, entries: {} }));
    const result = await runSimWorldPackInProcess({ world: 'tools', seed: 1, engine: 'legacy', only: null, runDir: join(root, 'run'), packRoot, expectFile, expectBaseFile: null, sourceRoot: root });
    expect(result.rows.find(row => row.scenario === 'MISSING')).toMatchObject({ actual: 'infra-error', diffFirstLine: 'tool missing: elanous-no-such-tool-57555' });
    expect(result.rows.find(row => row.scenario === 'RUNNABLE')).toMatchObject({ actual: 'infra-error', diffFirstLine: 'module load failed: shared import failed' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a missing tool is recorded on both requested engines before engine filtering', async () => {
  const root = mkdtempSync(join(tmpdir(), 'shared-scene-both-engines-'));
  try {
    const packRoot = join(root, 'worlds');
    const module = 'src/ux-sim/sim-world/tools/shared-both.ts';
    mkdirSync(join(packRoot, 'packs/tools'), { recursive: true });
    mkdirSync(join(root, 'src/ux-sim/sim-world/tools'), { recursive: true });
    writeFileSync(join(packRoot, 'packs/tools/shared-both.yaml'), `schema: 1\nworld: tools\nscenarios:\n  - { id: MISSING, module: ${module}, tools: [elanous-no-such-tool-57555-both] }\n  - { id: RUNNABLE, module: ${module} }\n`);
    writeFileSync(join(root, module), `export const simWorldScenarios = [
      { id: 'MISSING', title: 'missing', engines: ['graph'], async run() { throw new Error('must not run'); } },
      { id: 'RUNNABLE', title: 'runnable', async run() { return { ok: true }; } },
    ];\n`);
    const expectFile = join(root, 'expect.json');
    writeFileSync(expectFile, JSON.stringify({ schema: 1, entries: {} }));
    const result = await runSimWorldPackInProcess({ world: 'tools', seed: 1, engine: 'both', only: null, runDir: join(root, 'run'), packRoot, expectFile, expectBaseFile: null, sourceRoot: root });
    expect(result.rows.filter(row => row.scenario === 'MISSING').map(row => [row.engine, row.actual, row.diffFirstLine])).toEqual([
      ['legacy', 'infra-error', 'tool missing: elanous-no-such-tool-57555-both'],
      ['graph', 'infra-error', 'tool missing: elanous-no-such-tool-57555-both'],
    ]);
    expect(result.rows.filter(row => row.scenario === 'RUNNABLE').map(row => [row.engine, row.actual])).toEqual([
      ['legacy', 'pass'],
      ['graph', 'pass'],
    ]);
    expect(result.events.some(event => event.kind === 'engine-unsupported' && event.detail.includes('MISSING'))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
