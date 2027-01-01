import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadGitLockPolicy, onOwnDisk, reapGitLocks, reaperAuditPath, removesGitLocks } from './index.js';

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

test('an own machine without the tag is only listed', () => {
  const tags = loadGitLockPolicy()!.removeTags, may = (host: Parameters<typeof removesGitLocks>[0]) => removesGitLocks(host, tags);
  expect(may(undefined)).toBe(false);
  expect(may({ hq: false })).toBe(false);
  expect(may({ hq: false, tags: ['role:hand', 'role:gate'] })).toBe(false);
  expect(may({ hq: false, tags: ['cleanup:git-locks'] })).toBe(true);
  expect(may({ hq: false, tags: ['cloud:aws'] })).toBe(true);
  expect(may({ hq: false, preemptible: true })).toBe(true);
  expect(may({ hq: true })).toBe(true);
});

test('a repository on a network disk is not looked at: the lock may belong to a process of another machine', () => {
  const root = mkdtempSync(join(tmpdir(), 'git-lock-network-'));
  try {
    const repo = join(root, 'repo.git'), file = join(repo, 'shallow.lock'), old = new Date('2026-12-14T03:23:00Z');
    for (const dir of ['objects', 'refs']) mkdirSync(join(repo, dir), { recursive: true });
    writeFileSync(join(repo, 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(file, 'lock contents'); utimesSync(file, old, old);
    const result = reapGitLocks({ stateRoot: root, host: 'host-a', by: 'GUARDIAN', home: root, apply: true, nowMs: Date.parse('2026-12-14T12:23:00Z'),
      policy: { roots: [repo], names: ['shallow.lock'], worktreeNames: [], staleMin: 60 } }, () => [], undefined, () => false);
    expect(result).toEqual({ candidates: [], removed: [], errors: [] });
    expect(existsSync(file)).toBe(true);
    expect([onOwnDisk(repo), onOwnDisk(join(root, 'gone'))]).toEqual([true, false]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
