import assert from 'node:assert/strict';
import { mkdirSync, copyFileSync, symlinkSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import type { SimWorldScenario } from '../types.js';

const name = 'no two tracked files have names that differ only in case';
const file = 'scripts/ratchets/path-case-twins.test.ts';
const historical = '32465429bfdc4491246a0e52cf0596e2e1879b05';
const root = resolve(import.meta.dir, '../../../..');

function run(command: string, args: string[], cwd: string) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 60_000, maxBuffer: 4 * 1024 * 1024 });
  if (result.error || result.signal || result.status === null) throw new Error(`${command} could not run: ${result.error ?? result.signal}`);
  return { status: result.status, output: result.stdout + result.stderr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-RED-32465429BFDC-PROOF',
  title: 'Case-twin ratchet detects the historical collision and passes now',
  async run(ctx) {
    let scratch: string | undefined;
    try {
      const current = run(process.execPath, ['test', file, '-t', name], root);
      assert.equal(current.status, 0, current.output);
      assert.match(current.output, /\b1 pass\b/);
      assert.match(current.output, /\b0 fail\b/);

      // A separate index is essential: the test isolation preload removes GIT_INDEX_FILE.
      scratch = mkdtempSync(join(ctx.universeRoot, 'case-twins-history-'));
      const repo = join(scratch, 'repo');
      const cloned = run('git', ['-c', 'gc.auto=0', 'clone', '-q', '--shared', '--no-checkout', root, repo], root);
      assert.equal(cloned.status, 0, cloned.output);
      const tree = run('git', ['read-tree', historical], repo);
      assert.equal(tree.status, 0, tree.output);
      mkdirSync(join(repo, 'scripts/ratchets'), { recursive: true });
      copyFileSync(join(root, file), join(repo, file));
      symlinkSync(join(root, 'src'), join(repo, 'src'), 'dir');
      const old = run('bun', ['test', join(repo, file), '-t', name], root);
      assert.equal(old.status, 1, old.output);
      assert.match(old.output, /\b0 pass\b/);
      assert.match(old.output, /\b1 fail\b/);
      assert.ok(old.output.includes(`(fail) ${name}`), old.output);
      for (const path of [
        'src/ux-sim/worlds/expect/desktop/SCENE-LOOKS-MAC-LOGIN-WINDOW-IS-SEEN-REST-REMAINING.json',
        'src/ux-sim/worlds/expect/desktop/scene-looks-mac-login-window-is-seen-rest-remaining.json',
        'src/ux-sim/worlds/packs/desktop/SCENE-LOOKS-MAC-LOGIN-WINDOW-IS-SEEN-REST-REMAINING.yaml',
        'src/ux-sim/worlds/packs/desktop/scene-looks-mac-login-window-is-seen-rest-remaining.yaml',
      ]) assert.ok(old.output.includes(path), `historical collision missing ${path}: ${old.output}`);
      ctx.recorder.event('case-twin-ratchet', { historical, historicalResult: '0 pass / 1 fail', currentResult: '1 pass / 0 fail' });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.stack ?? error.message : String(error) };
    } finally {
      if (scratch) rmSync(scratch, { recursive: true, force: true });
    }
  },
}];
