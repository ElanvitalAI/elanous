import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const base = '95eca7c41725dab93a80d2252012b8b8c9774f37';
const file = 'src/worker/capsule-salvage-push.sim.test.ts';
const name = 'S6 real driver: local salvage opens a draft for changes';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-5D46DBEEC0CABB718D31-PROOF',
  title: 'Salvage cleanup regression is red on recorded main and green with the repair',
  async run(ctx) {
    const dir = mkdtempSync(join(tmpdir(), 'salvage-proof-'));
    try {
      const clone = spawnSync('git', ['clone', '--quiet', '--shared', '--no-hardlinks', root, dir], { encoding: 'utf8' });
      assert.equal(clone.status, 0, clone.stderr);
      symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'), 'dir');
      const run = () => {
        const result = spawnSync('bun', ['test', file, '-t', name], { cwd: dir, encoding: 'utf8', timeout: 120_000 });
        return { status: result.status, output: (result.stdout ?? '') + (result.stderr ?? ''), error: result.error?.message };
      };
      const green = run();
      assert.equal(green.status, 0, JSON.stringify(green));
      assert.match(green.output, /\b1 pass\b/);
      assert.match(green.output, /\b0 fail\b/);
      const original = spawnSync('git', ['show', `${base}:${file}`], { cwd: dir, encoding: 'utf8' });
      assert.equal(original.status, 0, original.stderr);
      writeFileSync(join(dir, file), original.stdout);
      const red = run();
      assert.equal(red.status, 1, JSON.stringify(red));
      assert.match(red.output, /\b0 pass\b/);
      assert.match(red.output, /\b1 fail\b/);
      assert.ok(red.output.includes(`(fail) ${name}`), red.output);
      assert.ok(red.output.includes('Expected: 1') && red.output.includes('Received: 0'), red.output);
      ctx.recorder.event('salvage.recovery-proof', { base, file, name, green: '1 pass / 0 fail', red: '0 pass / 1 fail', mainAfterRepair: 'not measured: requires landing on main' });
      return { ok: true };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
