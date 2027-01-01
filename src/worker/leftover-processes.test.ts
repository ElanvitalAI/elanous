import { expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { quietCheckouts } from './spot-checkpoint.js';
import { LEFTOVER_AWK } from './leftover-processes.js';

const DAY = 86_400;
const left = (rows: string, old = DAY) => spawnSync('awk', ['-v', `old=${old}`, LEFTOVER_AWK], { input: rows + '\n', encoding: 'utf8' }).stdout.split('\n').filter(Boolean).sort();

test('only a family under no login that started nothing for the time is left over', () => {
  const rows = ['1 0 999999 systemd', '10 1 999999 sshd', `11 10 ${DAY * 2} bash`,        // somebody's login
    `20 1 ${DAY + 1} bun`, `21 20 ${DAY} sh`,                                              // left over, both
    `30 1 ${DAY * 4} bun`, '31 30 40 sh',                                                  // it still starts things
    `40 1 ${DAY - 1} bun`, `50 99 ${DAY * 2} bun`].join('\n');                             // too young · parents unknown
  expect(left(rows)).toEqual(['20', '21']);
  expect(left(rows, 0)).toEqual([]);
});

// 12-29: a test 26 hours old in a hand's checkout, and two batches that had ended on that spot were not collected for three hours.
test.if(process.platform === 'linux')('a left-over test in one checkout does not make a server busy, a young process does', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'leftover-'))), run = (...a: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: root });
  run('init', '-q'); run('commit', '-q', '--allow-empty', '-m', 'x'); run('worktree', 'add', '-q', '-b', 'side', join(root, 'side'));
  const body = spawn('sleep', ['60'], { cwd: join(root, 'side'), stdio: 'ignore' }); // wait-reason: a real process with its folder in the checkout; ended below
  const quiet = (age: number, sec: number) => {
    writeFileSync(join(root, 'ps'), `#!/bin/sh\necho '${body.pid} 1 ${age} bun'\n`, { mode: 0o755 });
    return spawnSync('bash', ['-c', quietCheckouts(root, sec)], { cwd: '/', env: { ...process.env, PATH: root + delimiter + process.env.PATH } }).status;
  };
  try { expect([quiet(DAY + 1, DAY), quiet(DAY - 1, DAY), quiet(DAY + 1, 0)]).toEqual([0, 1, 1]); }
  finally { body.kill('SIGKILL'); rmSync(root, { recursive: true, force: true }); }
}, 60_000);
