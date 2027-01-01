import { expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ONLY_HERE, askOnlyHere, readOnlyHere } from './wind-down.js';

test('search identifies a home file outside every git repository', () => {
  const root = mkdtempSync(join(tmpdir(), 'wind-down-files-'));
  const home = join(root, 'home');
  mkdirSync(home);
  const file = join(home, 'note.txt');
  writeFileSync(file, 'only here');
  const script = ONLY_HERE.replace(' /tmp /var/tmp /mnt /data /srv', '');
  const result = spawnSync('bash', ['-c', script], { env: { ...process.env, HOME: home }, encoding: 'utf8' });
  expect(result.status).toBe(0);
  expect(result.stdout).toContain(`FILE\t9\t${file}`);
  expect(readOnlyHere(result)).toContain(`FILE ${file} (9 bytes)`);
});

test('a clean remote checkout is not inventoried as ordinary files', () => {
  const home = mkdtempSync(join(tmpdir(), 'wind-down-git-'));
  const env = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 't@t' };
  const git = (...args: string[]) => { const r = spawnSync('git', args, { cwd: home, env, encoding: 'utf8' }); expect(r.status).toBe(0); };
  git('init', '-q', '--bare', 'remote.git');
  git('clone', '-q', 'remote.git', 'checkout');
  writeFileSync(join(home, 'checkout', 'tracked.txt'), 'tracked');
  git('-C', 'checkout', 'add', 'tracked.txt');
  git('-C', 'checkout', 'commit', '-q', '-m', 'initial');
  git('-C', 'checkout', 'push', '-q', 'origin', 'HEAD');
  const script = ONLY_HERE.replace(' /tmp /var/tmp /mnt /data /srv', '');
  const result = spawnSync('bash', ['-c', script], { env, encoding: 'utf8' });
  expect(result.status).toBe(0);
  expect(result.stdout).not.toContain('tracked.txt');
});

test('completed answers are consumed rather than reused on the next pass', () => {
  const home = mkdtempSync(join(tmpdir(), 'wind-down-cache-'));
  const env = { ...process.env, HOME: home };
  const key = join(home, '.elanous/wind-down/files-v1-20261223130000');
  mkdirSync(key, { recursive: true });
  writeFileSync(join(key, 'out'), 'FILE\t9\t/tmp/note\nSEARCHED\n');
  writeFileSync(join(key, 'done'), '');
  const script = askOnlyHere('2026-12-23T13:00:00Z').replace(' /tmp /var/tmp /mnt /data /srv', '');
  const first = spawnSync('bash', ['-c', script], { env, encoding: 'utf8' });
  expect(readOnlyHere(first)).toEqual(['FILE /tmp/note (9 bytes)']);
  const next = spawnSync('bash', ['-c', script], { env, encoding: 'utf8' });
  expect(readOnlyHere(next)).toBeNull();
});

test('an unreadable folder is named without exposing its contents', () => {
  const home = mkdtempSync(join(tmpdir(), 'wind-down-unreadable-'));
  chmodSync(home, 0o777);
  const hidden = join(home, 'private'); mkdirSync(hidden); writeFileSync(join(hidden, 'secret'), 'secret-content'); chmodSync(hidden, 0);
  try {
    const script = ONLY_HERE.replace(' /tmp /var/tmp /mnt /data /srv', '');
    const ids = process.getuid?.() === 0 ? { uid: 65534, gid: 65534 } : {};
    const result = spawnSync('bash', ['-c', script], { ...ids, env: { ...process.env, HOME: home }, encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(readOnlyHere(result)).toContain(`UNREADABLE ${hidden}`);
    expect(result.stdout).not.toContain('secret-content');
  } finally { chmodSync(hidden, 0o700); }
});

test('an interrupted or failed inventory never becomes a completed answer', () => {
  expect(readOnlyHere({ status: 1, stdout: 'FILE\t9\t/tmp/note\nSEARCHED\n' })).toBeNull();
  expect(readOnlyHere({ status: 0, stdout: 'FILE\t9\t/tmp/note\n' })).toBeNull();
});

test('a malformed completed inventory never permits power-off', () => {
  for (const record of ['FILE\t9', 'FILE\tNaN\t/tmp/note', 'FILE\t9\trelative', 'UNKNOWN\t9\t/tmp/note', 'ONLY\tchanged\t/tmp/repo', 'FILE\t9\t/tmp/a\textra']) {
    expect(readOnlyHere({ status: 0, stdout: `${record}\nSEARCHED\n` })).toBeNull();
  }
  expect(readOnlyHere({ status: 0, stdout: 'SEARCHED\n' })).toEqual([]);
});
