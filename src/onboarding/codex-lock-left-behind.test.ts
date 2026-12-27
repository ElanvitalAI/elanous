import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withCodexLock } from './provider-tool-wiring.js';

test('a lock left by a cut program is taken over, a fresh one is respected', () => {
  const root = mkdtempSync(join(tmpdir(), 'codex-lock-')), lock = join(root, 'ai-connect-codex.json.lock');
  try {
    mkdirSync(lock);
    expect(() => withCodexLock({ root, home: root }, () => 'ran')).toThrow('busy');
    const longAgo = new Date(Date.now() - 3_600_000);
    utimesSync(lock, longAgo, longAgo);
    expect(withCodexLock({ root, home: root }, () => 'ran')).toBe('ran');
    expect(existsSync(lock)).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
