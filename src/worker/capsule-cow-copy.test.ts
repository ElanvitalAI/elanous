// The plain copy of a work folder: on a disk that cannot share blocks it is made in one go, and a way that fails leaves nothing to the next one.
import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { materializeCowTree } from './capsule-cow.js';
import { snapshotFs } from './capsule-snapshot-posix.js';

const lowerOf = (root: string): string => {
  const lower = join(root, 'lower');
  mkdirSync(join(lower, 'src'), { recursive: true }); mkdirSync(join(root, 'deps', 'node_modules'), { recursive: true });
  writeFileSync(join(lower, 'a.txt'), 'a\n'); writeFileSync(join(lower, 'src', 'b.sh'), 'b\n'); chmodSync(join(lower, 'src', 'b.sh'), 0o755);
  symlinkSync('../deps/node_modules', join(lower, 'node_modules'));
  snapshotFs.seal(lower);
  return lower;
};

// Both stand-ins behave as cp does: a tree half copied, then an error. `calls` keeps what was asked.
const withCp = async (body: string, run: (root: string, calls: () => string[]) => Promise<void>): Promise<void> => {
  const root = mkdtempSync(join(tmpdir(), 'cow-copy-')), bin = join(root, 'bin'), log = join(root, 'calls'), path = process.env.PATH;
  const real = execFileSync('which', ['cp'], { encoding: 'utf8' }).trim();
  mkdirSync(bin); writeFileSync(log, '');
  writeFileSync(join(bin, 'cp'), `#!/bin/sh\necho "$*" >> '${log}'\nREAL='${real}'\n${body}\n`, { mode: 0o755 });
  process.env.PATH = `${bin}${delimiter}${path}`;
  try { await run(root, () => readFileSync(log, 'utf8').trim().split('\n')); } finally { process.env.PATH = path; snapshotFs.remove(root); }
};
const whole = (dir: string): void => {
  expect([readFileSync(join(dir, 'a.txt'), 'utf8'), readFileSync(join(dir, 'src', 'b.sh'), 'utf8'), readlinkSync(join(dir, 'node_modules'))]).toEqual(['a\n', 'b\n', '../deps/node_modules']);
  writeFileSync(join(dir, 'a.txt'), 'changed\n');
};

test.if(process.platform === 'linux')('a disk that cannot share blocks is asked with one file, and the tree is copied once', async () => {
  await withCp(`case "$1" in --reflink=always) echo 'cp: failed to clone: Operation not supported' >&2; exit 1;; esac\nexec "$REAL" "$@"`, async (root, calls) => {
    const cow = await materializeCowTree(lowerOf(root), join(root, 'cow'), { platform: 'linux', uid: 1000 });
    expect(cow.backend).toBe('copy'); whole(cow.dir);
    expect(calls().map(c => c.split(' ')[0])).toEqual(['--reflink=always', '-dR']);
    expect(calls()[0]).toContain('/lower/a.txt');
  });
});

test.if(process.platform !== 'win32')('a copy that ends half way leaves nothing behind, and the next way makes the whole tree', async () => {
  await withCp(`for last; do :; done\n[ -d "$last" ] && ln -s ../deps/node_modules "$last/node_modules"\necho 'cp: stopped' >&2; exit 1`, async root => {
    const cow = await materializeCowTree(lowerOf(root), join(root, 'cow'), { backend: 'copy' });
    expect(cow.backend).toBe('copy'); whole(cow.dir);
    await cow.cleanup(); expect(existsSync(cow.root)).toBe(false);
  });
});
