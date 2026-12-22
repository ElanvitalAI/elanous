// PACKAGE-NO-SYMLINK: npm leaves symlinks out of the package without a word. A linked file works in the repository and is missing in the
// installed copy (12-21: the HEAL policy was a link, and every installed HEAL run failed from its first day).
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { packedLinks } from './packed-links.js';

const repo = resolve(import.meta.dir, '../..');
const LINK_MODE = '120000';

test('no tracked file that ships in the package is a symlink', () => {
  const r = spawnSync('git', ['ls-files', '-s'], { cwd: repo, encoding: 'utf8', maxBuffer: Infinity });
  expect(r.status).toBe(0);
  expect(r.stdout).toContain('graphs/policies/heal-loop.yaml');
  expect(packedLinks(r.stdout)).toEqual([]);
});

test('the check sees a link, and leaves unpacked trees alone', () => {
  expect(packedLinks(`${LINK_MODE} abc 0\tgraphs/policies/x.yaml\n100644 abc 0\tgraphs/policies/y.yaml\n${LINK_MODE} abc 0\tapps/ios/z.swift\n`)).toEqual(['graphs/policies/x.yaml']);
});
