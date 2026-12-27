import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dir, '..');

test('the coordinator proof remains green after origin/main includes the repair', () => {
  const temp = mkdtempSync(join(tmpdir(), 'main-types-b46-post-merge-'));
  const run = (command: string, args: string[], cwd: string, timeout = 120_000) => { // 출처: #37153 public-export loaded-host bound
    const result = spawnSync(command, args, {
      cwd, encoding: 'utf8', timeout,
      env: { ...process.env, MAIN_TYPES_B46_POST_MERGE_NESTED: '1' },
    });
    if (result.error || result.signal || result.status !== 0) {
      throw new Error(`${command} ${args.join(' ')}: expected exit 0, observed ${result.status ?? result.signal ?? result.error?.message}\n${result.stdout ?? ''}${result.stderr ?? ''}`);
    }
    return result;
  };
  try {
    const copy = join(temp, 'checkout');
    run('git', ['clone', '--quiet', '--shared', root, copy], root);
    // Model the post-merge state: the remote-tracking branch includes this checkout.
    run('git', ['update-ref', 'refs/remotes/origin/main', 'HEAD'], copy);
    symlinkSync(join(root, 'node_modules'), join(copy, 'node_modules'), 'dir');
    const result = run('bun', ['test', 'test/main-types-b46b0a591348-proof.test.ts'], copy, 600_000);
    expect(result.stderr + result.stdout).toContain('0 fail');
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}, 660_000);
