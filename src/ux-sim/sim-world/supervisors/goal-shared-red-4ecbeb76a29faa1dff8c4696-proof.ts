import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldScenarios as databaseScenes } from './SPOT-BRINGS-TEST-DATABASE.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const target = 'src/ux-sim/sim-world/supervisors/SPOT-BRINGS-TEST-DATABASE.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-4ECBEB76A29FAA1DFF8C4696-PROOF',
  title: 'Database scene typechecks with the PWA environment and preserves unrelated work',
  async run(ctx) {
    const sentinel = join(ctx.universeRoot, 'unrelated-work.txt');
    writeFileSync(sentinel, 'unrelated pull request changes\n');
    const before = readFileSync(join(repo, target), 'utf8');
    const check = spawnSync(join(repo, 'node_modules/.bin/tsgo'), [
      '--ignoreConfig', '--noEmit', '--target', 'ES2022', '--module', 'ESNext',
      '--moduleResolution', 'bundler', '--strict', '--skipLibCheck', '--esModuleInterop',
      '--types', 'bun-types', '--pretty', 'false', 'types/next-process-env-mirror.d.ts', target,
    ], { cwd: repo, encoding: 'utf8', timeout: 180_000, maxBuffer: 16 * 1024 * 1024 });
    assert.equal(check.error, undefined, 'typechecker must start');
    assert.equal(check.signal, null, 'typechecker must not time out');
    const output = `${check.stdout}${check.stderr}`;
    const diagnostics = output.split('\n').filter(line => /^.+\(\d+,\d+\): error TS\d+:/.test(line));
    assert.ok(check.status === 0 || ((check.status === 1 || check.status === 2) && diagnostics.length > 0), `typechecker failed to run: ${output}`);
    const targetErrors = output.split('\n').filter(line => line.startsWith(`${target}(`) && line.includes('error TS'));
    ctx.recorder.event('database.typecheck', { status: check.status, targetErrors });
    assert.deepEqual(targetErrors, [], `database scene must have no type errors: ${output}`);
    const scene = databaseScenes.find(s => s.id === 'SPOT-BRINGS-TEST-DATABASE');
    assert.ok(scene, 'real database scene exists');
    const result = await scene.run(ctx);
    assert.equal(result.ok, true, 'the existing database behavior stays green');
    assert.equal(readFileSync(sentinel, 'utf8'), 'unrelated pull request changes\n');
    assert.equal(readFileSync(join(repo, target), 'utf8'), before, 'typecheck and scene do not change the source');
    ctx.recorder.event('database.unrelated-preserved', { content: readFileSync(sentinel, 'utf8') });
    return { ok: true };
  },
}];
