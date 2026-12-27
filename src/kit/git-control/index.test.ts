import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { objectPresence } from './index.js';

test('present and missing objects are distinguished without fetching', () => {
  const root = mkdtempSync(join(tmpdir(), 'object-presence-'));
  try {
    execFileSync('git', ['init', '-q', root]);
    writeFileSync(join(root, 'f'), 'test');
    execFileSync('git', ['-C', root, 'add', 'f']);
    execFileSync('git', ['-C', root, '-c', 'user.name=test', '-c', 'user.email=test@test', 'commit', '-qm', 'test']);
    expect(objectPresence(root, 'HEAD^{commit}')).toBe('there');
    expect(objectPresence(root, 'a'.repeat(40) + '^{commit}')).toBe('not there');
    expect(objectPresence(join(root, 'missing'), 'HEAD')).toBe('not known in time');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
