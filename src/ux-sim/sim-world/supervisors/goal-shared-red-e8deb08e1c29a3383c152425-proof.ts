import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldScenarios as fleetScenes } from '../worker/fleet-pool.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const target = 'src/ux-sim/sim-world/worker/fleet-pool.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-E8DEB08E1C29A3383C152425-PROOF',
  title: 'Fleet pool scene typechecks and preserves unrelated work',
  async run(ctx) {
    const sentinel = join(ctx.universeRoot, 'unrelated-change.txt');
    writeFileSync(sentinel, 'unrelated pull request change\n');
    const before = readFileSync(join(repo, target), 'utf8');
    const check = spawnSync(join(repo, 'node_modules/.bin/tsgo'), [
      '--ignoreConfig', '--noEmit', '--target', 'ES2022', '--module', 'ESNext',
      '--moduleResolution', 'bundler', '--strict', '--skipLibCheck', '--esModuleInterop',
      '--types', 'bun-types', '--pretty', 'false', target,
    ], { cwd: repo, encoding: 'utf8' });
    const output = `${check.stdout ?? ''}${check.stderr ?? ''}`;
    ctx.recorder.event('fleet-pool.typecheck', { status: check.status, output });
    assert.equal(check.error, undefined, 'typechecker must start');
    assert.equal(check.signal, null, 'typechecker must not be killed');
    assert.equal(check.status, 0, `fleet pool focused typecheck must pass: ${output}`);
    const scene = fleetScenes.find(s => s.id === 'FLEET-POOL-BODY-BY-SHAPE');
    assert.ok(scene, 'fleet pool scene must exist');
    const result = await scene.run(ctx);
    assert.deepEqual(result, { ok: true }, 'real fleet pool placement must pass');
    assert.equal(readFileSync(sentinel, 'utf8'), 'unrelated pull request change\n');
    assert.equal(readFileSync(join(repo, target), 'utf8'), before, 'typecheck must not edit source');
    return { ok: true };
  },
}];
