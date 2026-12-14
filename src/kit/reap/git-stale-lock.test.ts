import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reapGitLocks, reaperAuditPath } from './index.js';

test('reap backs up and audits an ownerless nine-hour shallow lock', () => {
  const root = mkdtempSync(join(tmpdir(), 'git-lock-reap-'));
  try {
    const repo = join(root, 'repo.git');
    mkdirSync(repo);
    writeFileSync(join(repo, 'HEAD'), 'ref: refs/heads/main\n');
    mkdirSync(join(repo, 'objects'));
    mkdirSync(join(repo, 'refs'));
    const file = join(repo, 'shallow.lock');
    writeFileSync(file, 'lock contents');
    const old = new Date('2026-12-14T03:23:00Z');
    utimesSync(file, old, old);
    const result = reapGitLocks({
      stateRoot: root, host: 'host-a', by: 'GUARDIAN', home: root, apply: true,
      nowMs: Date.parse('2026-12-14T12:23:00Z'),
      policy: { roots: [repo], names: ['shallow.lock'], worktreeNames: [], staleMin: 60 },
    }, () => []);
    expect(result.candidates).toHaveLength(1);
    expect(result.removed).toHaveLength(1);
    expect(existsSync(file)).toBe(false);
    expect(readFileSync(result.removed[0]!.backupPath, 'utf8')).toBe('lock contents');
    expect(readFileSync(reaperAuditPath(root), 'utf8').trim().split('\n')).toHaveLength(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
