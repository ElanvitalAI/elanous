// TSC-RADIUS diagnostic keys across worktrees — expectations are independent literals.
import { expect, test } from 'bun:test';
import { newDiagnostics, normalizeDiagnostics } from './index.js';

test('a diagnostic naming the tree\'s absolute path is the same key in head and base worktrees (12-04 e2e #42373)', () => {
  const head = normalizeDiagnostics('src/d/b.ts(96,23): error TS4058: Return type uses name \'J\' from external module "/w/head-wt/src/llm/j" but cannot be named.\n', ['/w/head-wt']);
  const base = normalizeDiagnostics('src/d/b.ts(90,23): error TS4058: Return type uses name \'J\' from external module "/w/base-wt-1/src/llm/j" but cannot be named.\n', ['/w/base-wt-1/']);
  expect(head).toEqual(['src/d/b.ts: error TS4058: Return type uses name \'J\' from external module "src/llm/j" but cannot be named.']);
  expect(newDiagnostics(head, base)).toEqual([]);
});
