import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const file = 'scripts/ratchets/path-case-twins.test.ts';
const name = 'no two tracked files have names that differ only in case';

function run(command: string, args: string[], cwd: string) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 120_000, maxBuffer: 16 * 1024 * 1024 });
  if (result.error || result.signal || result.status === null) throw new Error(`${command}: ${result.error ?? result.signal}`);
  return { status: result.status, output: result.stdout + result.stderr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-78303040D51946FE88A0AFD8-PROOF',
  title: 'The real case-twin check passes and preserves unrelated changes',
  async run(ctx) {
    const scratch = mkdtempSync(join(ctx.universeRoot, 'case-twins-'));
    try {
      const current = run(process.execPath, ['test', file, '-t', name], root);
      assert.equal(current.status, 0, current.output);
      assert.match(current.output, /\b1 pass\b/);
      assert.match(current.output, /\b0 fail\b/);

      const git = (...args: string[]) => {
        const result = run('git', args, scratch);
        assert.equal(result.status, 0, result.output);
      };
      git('init', '-q');
      mkdirSync(join(scratch, 'scripts/ratchets'), { recursive: true });
      copyFileSync(join(root, file), join(scratch, file));
      symlinkSync(join(root, 'src'), join(scratch, 'src'), 'dir');
      writeFileSync(join(scratch, 'package.json'), '{}\n');
      writeFileSync(join(scratch, 'Example.txt'), 'first\n');
      writeFileSync(join(scratch, 'example.txt'), 'second\n');
      writeFileSync(join(scratch, 'unrelated.txt'), 'unrelated change\n');
      git('add', 'package.json', 'Example.txt', 'example.txt', 'unrelated.txt');
      const check = () => run(process.execPath, ['test', join(scratch, file), '-t', name], root);
      const red = check();
      assert.equal(red.status, 1, red.output);
      assert.match(red.output, /\b1 fail\b/);
      assert.ok(red.output.includes('Example.txt') && red.output.includes('example.txt'), red.output);
      git('rm', '-q', '--cached', 'example.txt');
      const green = check();
      assert.equal(green.status, 0, green.output);
      assert.match(green.output, /\b1 pass\b/);
      assert.match(green.output, /\b0 fail\b/);
      assert.equal(readFileSync(join(scratch, 'unrelated.txt'), 'utf8'), 'unrelated change\n');
      assert.equal(run('git', ['show', ':unrelated.txt'], scratch).output, 'unrelated change\n');
      ctx.recorder.event('case-twins', { current: '1 pass / 0 fail', collision: '1 fail', repaired: '1 pass / 0 fail', unrelated: 'preserved' });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.stack ?? error.message : String(error) };
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
}];
