import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertMirrorTargetIsSafeUnderTest } from './store.js';

describe('mirror operating-home protection', () => {
  test('redirected temporary HOME cannot hide either operating account, including symlinks', () => {
    const root = mkdtempSync(join(tmpdir(), 'mirror-home-fixture-'));
    try {
      const operatingHome = join(root, 'operator');
      const redirectedHome = join(root, 'redirected');
      const opts = { operatingHome };
      const env = { NODE_ENV: 'test' };
      for (const account of ['.codex', '.codex-team']) {
        const target = join(operatingHome, account, 'auth.json');
        expect(() => assertMirrorTargetIsSafeUnderTest(target, env, redirectedHome, opts)).toThrow();
        const link = join(root, `link-${account}`);
        symlinkSync(join(operatingHome, account), link);
        expect(() => assertMirrorTargetIsSafeUnderTest(join(link, 'auth.json'), env, redirectedHome, opts)).toThrow();
      }
      expect(() => assertMirrorTargetIsSafeUnderTest(join(redirectedHome, '.codex', 'auth.json'), env, redirectedHome, opts)).not.toThrow();
      expect(() => assertMirrorTargetIsSafeUnderTest(join(operatingHome, '.codex', 'auth.json'), {}, redirectedHome, opts)).not.toThrow();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
