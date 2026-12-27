import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { userInfo } from 'node:os';
import { testCliBootRefusal } from './test-cli-boot.js';
import { EXTRA_OPS_ROOTS_ENV } from './test-write-guard.js';

const ops = join(userInfo().homedir, '.elanous');
const NEEDED = 'a separate test settings folder is required';

describe('test CLI boot isolation', () => {
  test('installed settings and conflicting state roots are refused', () => {
    expect(testCliBootRefusal([], { NODE_ENV: 'test', ELANOUS_STATE_DIR: ops })).toContain(NEEDED);
    expect(testCliBootRefusal(['--config-dir', ops], { NODE_ENV: 'test' })).toContain(NEEDED);
    expect(testCliBootRefusal(['--config-dir', '/tmp/test-settings'], { NODE_ENV: 'test', ELANOUS_STATE_DIR: ops })).toContain(NEEDED);
    expect(testCliBootRefusal(['bun', 'entry', `--test=${ops}`], { NODE_ENV: 'test', ELANOUS_STATE_DIR: '/tmp/test-settings' })).toContain(NEEDED);
  });
  test('separate settings are allowed', () => {
    expect(testCliBootRefusal(['--config-dir', '/tmp/test-settings'], { NODE_ENV: 'test' })).toBeUndefined();
    expect(testCliBootRefusal([], { NODE_ENV: 'test', ELANOUS_STATE_DIR: '/tmp/test-settings' })).toBeUndefined();
  });
  // A fleet server's work tree is inside the installed settings folder. Here that folder is widened to hold this source tree.
  test('the scratch folder of the source tree that runs is its own, also inside the installed settings folder', () => {
    const tree = join(import.meta.dir, '..', '..'), before = process.env[EXTRA_OPS_ROOTS_ENV];
    process.env[EXTRA_OPS_ROOTS_ENV] = tree;
    try {
      const at = (path: string) => testCliBootRefusal(['bun', 'entry', `--test=${path}`, '--help'], { NODE_ENV: 'test', ELANOUS_STATE_DIR: path });
      expect(at(join(tree, '.elanous-test', 'maturity-cli-1'))).toBeUndefined();
      for (const path of [tree, join(tree, '.elanous-test'), join(tree, 'state'), join(tree, '.elanous-test', '..', 'state'), join(ops, '.elanous-test', 'one')]) expect(at(path)).toContain(NEEDED);
    } finally { if (before === undefined) delete process.env[EXTRA_OPS_ROOTS_ENV]; else process.env[EXTRA_OPS_ROOTS_ENV] = before; }
  });
  test('--test makes its own folder: the boot of the test nexus goes on, whatever state folder it inherits', () => {
    for (const argv of [['bun', 'bin/elanous.mjs', 'nexus', 'run', '--test', '--tool-cwd', '/tmp/empty'], ['bun', 'bin/elanous.mjs', '--test', 'nexus', 'run', '--tool-cwd', '/tmp/empty']]) {
      expect(testCliBootRefusal(argv, { NODE_ENV: 'test' })).toBeUndefined();
      expect(testCliBootRefusal(argv, { NODE_ENV: 'test', ELANOUS_STATE_DIR: ops })).toBeUndefined();
    }
  });
});
