import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const repair = 'f67c6215e3b34e869342c31cd68df7ddc2f11388';
const scene = 'GOAL-POST-LAND-CORE-50590-PROOF';
const script = `
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './src/ux-sim/sim-world/land/goal-post-land-core-50590-proof.ts';
const root = mkdtempSync(join(tmpdir(), 'fork-regression-'));
try {
  const s = simWorldScenarios.find(x => x.id === '${scene}');
  if (!s) throw Error('Named scenario missing');
  const result = await s.run({ world: 'land', scenarioId: s.id, seed: 1, engine: 'graph', universeRoot: root,
    random: () => 0, recorder: { event: () => {} }, device: () => { throw Error('Unexpected device'); } });
  console.log(JSON.stringify(result));
  if (!result.ok) process.exitCode = 1;
} finally { rmSync(root, { recursive: true, force: true }); }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-67923A9F39E5A46D9AC6-PROOF',
  title: 'Fork persistence regression is green and detects removal of the original repair',
  async run(ctx) {
    const dir = mkdtempSync(join(tmpdir(), 'fork-recovery-proof-'));
    try {
      const clone = spawnSync('git', ['clone', '--quiet', '--shared', '--no-hardlinks', repo, dir], { encoding: 'utf8', timeout: 120000 });
      assert.equal(clone.status, 0, clone.stderr);
      symlinkSync(join(repo, 'node_modules'), join(dir, 'node_modules'), 'dir');
      const run = () => spawnSync('bun', ['-e', script], { cwd: dir, encoding: 'utf8', timeout: 120000 });
      const green = run();
      assert.equal(green.status, 0, green.stdout + green.stderr);
      assert.deepEqual(JSON.parse(green.stdout.trim()), { ok: true });
      const patch = spawnSync('git', ['show', '--format=', repair, '--', 'src/graph-runner/runner.ts'], { cwd: dir, encoding: 'utf8' });
      assert.equal(patch.status, 0, patch.stderr);
      assert.ok(patch.stdout.includes('fork failed and artifact cleanup failed'));
      const undo = spawnSync('git', ['apply', '--reverse', '-'], { cwd: dir, input: patch.stdout, encoding: 'utf8' });
      assert.equal(undo.status, 0, undo.stderr);
      const red = run();
      assert.equal(red.status, 1, red.stdout + red.stderr);
      const failure = JSON.parse(red.stdout.trim());
      assert.equal(failure.ok, false);
      assert.match(JSON.stringify(failure), /C1 fork persistence: failed=true clean=false/);
      ctx.recorder.event('fork.recovery-proof', { scene, repair, green: true, withoutRepair: false });
      return { ok: true };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
