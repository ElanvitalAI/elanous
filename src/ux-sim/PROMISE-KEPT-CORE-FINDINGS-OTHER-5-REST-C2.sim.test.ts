import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import type { SimWorldScenarioContext } from './sim-world/types.js';
import { simWorldScenarios } from './sim-world/supervisors/PROMISE-KEPT-CORE-FINDINGS-OTHER-5-REST-C2.js';

const id = 'PROMISE-KEPT-CORE-FINDINGS-OTHER-5-REST-C2';
const modulePath = 'src/ux-sim/sim-world/supervisors/PROMISE-KEPT-CORE-FINDINGS-OTHER-5-REST-C2.ts';
const packPath = 'src/ux-sim/worlds/packs/supervisors/PROMISE-KEPT-CORE-FINDINGS-OTHER-5-REST-C2.yaml';
const expectPath = 'src/ux-sim/worlds/expect/supervisors/PROMISE-KEPT-CORE-FINDINGS-OTHER-5-REST-C2.json';

test('C2 promise scene is registered with its shipped supervisor module', () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  expect(Bun.YAML.parse(readFileSync(packPath, 'utf8'))).toEqual({
    schema: 1,
    world: 'supervisors',
    scenarios: [{ id, module: modulePath }],
  });
  expect(JSON.parse(readFileSync(expectPath, 'utf8')).entries[`supervisors/${id}`].expect).toBe('green');
});

test('C2 runs without a host Git identity', () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'promise-kept-c2-no-identity-'));
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
    for (const key of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) delete env[key];
    const child = spawnSync(process.execPath, ['-e', `
      import { simWorldScenarios } from './src/ux-sim/sim-world/supervisors/PROMISE-KEPT-CORE-FINDINGS-OTHER-5-REST-C2.ts';
      console.log(JSON.stringify(await simWorldScenarios[0].run({ universeRoot: process.argv[1], seed: 1, recorder: { event() {} } })));
    `, universeRoot], { cwd: process.cwd(), env, encoding: 'utf8' });
    expect(child.status).toBe(0);
    expect(JSON.parse(child.stdout)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 240000);

test('C2 stays green for seeds 1..3 through the real mail entry and both engines', async () => {
  for (const seed of [1, 2, 3]) {
    const universeRoot = mkdtempSync(join(tmpdir(), `promise-kept-c2-${seed}-`));
    try {
      const ctx = { universeRoot, seed, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }

  const stateRoot = mkdtempSync(join(tmpdir(), 'promise-kept-c2-engines-'));
  try {
    const result = await runSimWorlds({
      stateRoot,
      runId: 'promise-kept-c2-engines',
      worldId: 'supervisors',
      only: id,
      seed: 1,
      engine: 'both',
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'],
      ['graph', 'green', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 240000);
