import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('FU-MAIN-CCC05F06752B3DE2A6BD-REST-REMAINING passes on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-ccc05f06-sim-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const result = await runSimWorlds({
      worldId: 'supervisors',
      seed: 1,
      engine: 'both',
      only: 'FU-MAIN-CCC05F06752B3DE2A6BD-REST-REMAINING',
      expectBaseFile: null,
      runId: 'FU-MAIN-CCC05F06752B3DE2A6BD-REST-REMAINING',
      stateRoot,
      packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'),
      isolate: 'inline',
    });
    expect(result.scenarios.map(s => [s.engine, s.actual, s.verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60_000);

test('sandboxed scene runs under the fleet child reach guard', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'judge-scene-child-'));
  try {
    const repo = resolve(import.meta.dir, '../../../..');
    const script = `
      import { runSimWorlds } from './src/ux-sim/sim-world/kernel.js';
      import { join, resolve } from 'node:path';
      const p = resolve('src/ux-sim/worlds');
      const r = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both',
        only: 'FU-MAIN-CCC05F06752B3DE2A6BD-REST-REMAINING', expectBaseFile: null,
        runId: 'fleet-child', stateRoot: process.env.TEST_SCENE_ROOT, packRoot: p,
        expectFile: join(p, 'sim-world-expect.json'), isolate: 'sandbox' });
      console.log(JSON.stringify(r.scenarios.map(s => [s.engine, s.actual, s.verdict])));
    `;
    const child = spawnSync(process.execPath, ['-e', script], {
      cwd: repo, encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'production', ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness', TEST_SCENE_ROOT: stateRoot },
    });
    expect(child.error).toBeUndefined();
    expect(child.status).toBe(0);
    expect(JSON.parse(child.stdout.trim())).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 75_000);
