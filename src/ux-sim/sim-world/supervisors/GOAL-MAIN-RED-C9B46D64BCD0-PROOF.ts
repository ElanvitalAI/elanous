import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const file = 'apps/pwa/scripts/static-generation.ts';
const testFile = 'apps/pwa/scripts/static-generation.test.ts';
const historical = 'c9b46d64bcd0b5989c74a0cf9a8e42df1ec455f6^';
const failureName = 'app-only dependency installation > stages app dependencies for repository imports when no ancestor node_modules exists';

function run(command: string, args: string[], cwd: string) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 600_000, maxBuffer: 4 * 1024 * 1024 });
  if (result.error || result.signal || result.status === null) throw new Error(`${command} could not run: ${result.error ?? result.signal}`);
  return { status: result.status, output: result.stdout + result.stderr };
}

function assertResult(output: string, status: number, passCount: number, failCount: number): void {
  assert.equal(status, passCount === 0 ? 1 : 0, output);
  assert.match(output, new RegExp(`\\b${passCount} pass\\b`), output);
  assert.match(output, new RegExp(`\\b${failCount} fail\\b`), output);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-RED-C9B46D64BCD0-PROOF',
  title: 'PWA app-local dependency staging is green and the removed main repair is red',
  async run(ctx) {
    let scratch: string | undefined;
    try {
      const current = run(process.execPath, ['test', testFile], root);
      assertResult(current.output, current.status, 19, 0);

      scratch = mkdtempSync(join(tmpdir(), 'main-red-c9b46-proof-'));
      const repo = join(scratch, 'repo');
      const cloned = run('git', ['-c', 'gc.auto=0', 'clone', '-q', '--shared', '--no-hardlinks', '--no-checkout', root, repo], root);
      assert.equal(cloned.status, 0, cloned.output);
      const checkout = run('git', ['checkout', '-q', 'HEAD'], repo);
      assert.equal(checkout.status, 0, checkout.output);
      symlinkSync(join(root, 'node_modules'), join(repo, 'node_modules'), 'dir');

      const oldProduct = run('git', ['show', `${historical}:${file}`], repo);
      assert.equal(oldProduct.status, 0, oldProduct.output);
      writeFileSync(join(repo, file), oldProduct.output);
      const removedRepair = run(process.execPath, ['test', testFile], repo);
      assert.equal(removedRepair.status, 1, removedRepair.output);
      assert.match(removedRepair.output, /\b18 pass\b/, removedRepair.output);
      assert.match(removedRepair.output, /\b1 fail\b/, removedRepair.output);
      assert.ok(removedRepair.output.includes(`(fail) ${failureName}`), removedRepair.output);
      assert.ok(removedRepair.output.includes('cannot find node_modules for installed package'), removedRepair.output);

      ctx.recorder.event('main-red-c9b46.proof', {
        current: '19 pass / 0 fail',
        removedRepair: '18 pass / 1 fail',
        failureName,
      });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.stack ?? error.message : String(error) };
    } finally {
      if (scratch) rmSync(scratch, { recursive: true, force: true });
    }
  },
}];
