import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { digestDependencyTree } from './worktree.js';

/** The digest as it was first written: stores sealed by an earlier version carry this value. */
function wholeFileDigest(root: string): string {
  const hash = createHash('sha256');
  const visit = (path: string, relative: string): void => {
    const stat = lstatSync(path);
    hash.update(`${relative}\0${stat.mode & ~0o222}\0`);
    if (stat.isSymbolicLink()) hash.update(`link:${readlinkSync(path)}\0`);
    else if (stat.isDirectory()) {
      hash.update('dir\0');
      for (const name of readdirSync(path).sort()) visit(join(path, name), relative ? `${relative}/${name}` : name);
    } else hash.update(`file:${readFileSync(path).toString('base64')}\0`);
  };
  visit(root, '');
  return hash.digest('hex');
}
function withTree(run: (root: string) => void) {
  const root = mkdtempSync(join(tmpdir(), 'deps-digest-'));
  try {
    mkdirSync(join(root, 'pkg'));
    // Around a 6-byte chunk: empty, shorter, exact, one more, several chunks with each remainder.
    for (const size of [0, 1, 5, 6, 7, 12, 13, 14]) writeFileSync(join(root, 'pkg', `f${size}`), Buffer.from(Array.from({ length: size }, (_, i) => (i * 37 + size) % 256)));
    symlinkSync('f6', join(root, 'pkg', 'link'));
    run(root);
  } finally { rmSync(root, { recursive: true, force: true }); }
}
test('chunked digest equals the digest of stores that already exist', () => withTree(root => {
  expect(digestDependencyTree(root, 6)).toBe(wholeFileDigest(root));
  expect(digestDependencyTree(root)).toBe(wholeFileDigest(root));
}));
test('one changed byte in a later chunk changes the digest', () => withTree(root => {
  const before = digestDependencyTree(root, 6);
  const file = join(root, 'pkg', 'f14'); const bytes = readFileSync(file); bytes[13]! ^= 1; writeFileSync(file, bytes);
  expect(digestDependencyTree(root, 6)).not.toBe(before);
}));
