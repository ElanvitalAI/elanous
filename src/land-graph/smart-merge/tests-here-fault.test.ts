import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInterrupted, testsOnThisHost } from './tests-here.js';

test('a load error or syntax error without a named test is red', () => {
  const tree = mkdtempSync(join(tmpdir(), 'merged-red-'));
  try {
    const file = 'broken.test.ts';
    for (const source of ["import './does-not-exist.js';\n", 'const = ;\n']) {
      writeFileSync(join(tree, file), source);
      const result = testsOnThisHost(process.cwd(), tree)({ worktree: tree, files: [file], main: 'unused' });
      expect(result.ok).toBe(false);
      expect(result.red).toBe(true);
      expect(result.unmeasured).toBeUndefined();
      expect(result.why).toContain(file);
    }
    expect(runInterrupted({ status: 1 }, '(fail) broken')).toBe(false);
    expect(runInterrupted({ status: 1 }, 'ETIMEDOUT')).toBe(true);
    expect(runInterrupted({ status: null, signal: 'SIGTERM' }, '')).toBe(true);
  } finally { rmSync(tree, { recursive: true, force: true }); }
});
