// DESKTOP-PTY-INTEL-1 — the pure diagnosis half (src/kit/pty-intel/diagnose.ts) — expected values are literals (rule 11).
// 사건: 로드맵 87행 «오른쪽 셸에서 실패한 명령을 eln 이 읽고 원인·다음 명령 제안(한 줄)».
import { describe, expect, test } from 'bun:test';
import { diagnoseLastBlock, diagnoseScreen, lastBlock, stripPrompt } from './diagnose.js';

const failScreen = [
  '% ls',
  'src  test',
  '% curl -s https://example.com/api',
  'zsh: curl: command not found',
  '%',
];

describe('lastBlock — the last command block of a plain screen', () => {
  test('the block is the lines before the trailing prompt; the prompt mark is stripped from the command', () => {
    expect(lastBlock(failScreen)).toEqual({ command: 'curl -s https://example.com/api', output: 'zsh: curl: command not found' });
  });
  test('stripPrompt drops the prompt word and mark; a plain line survives', () => {
    expect(stripPrompt('% ls -la')).toBe('ls -la');
    expect(stripPrompt('user@host ➜ git status')).toBe('git status');
    expect(stripPrompt('no mark here')).toBe('no mark here');
  });
  test('an empty screen or a lone prompt answers undefined', () => {
    expect(lastBlock([])).toBeUndefined();
    expect(lastBlock(['% '])).toBeUndefined();
  });
});

describe('diagnose — reason ⊕ next command, one line each (로드맵 87행)', () => {
  test('command not found → reason + ONE next command naming the missing tool', () => {
    expect(diagnoseScreen(failScreen)).toMatchObject({ ok: false, command: 'curl -s https://example.com/api', reason: 'command not found',
      next: 'which curl || need curl — install it first', evidence: 'zsh: curl: command not found' });
  });
  test('permission denied → the file is named in the next line', () => {
    expect(diagnoseScreen(['% ./run.sh', 'zsh: permission denied: ./run.sh', '%'])).toMatchObject({ ok: false, reason: 'permission denied', next: 'ls -l ./run.sh — check owner and mode' });
  });
  test('no such file or directory → the path', () => {
    expect(diagnoseScreen(['% cat cfg/app.yml', 'cat: cfg/app.yml: no such file or directory', '%'])).toMatchObject({ reason: 'no such file or directory', next: 'ls -la $(dirname cfg/app.yml) — the path is missing' });
  });
  test('merge conflict → git status; a passing block answers ok', () => {
    expect(diagnoseScreen(['% git merge main', 'CONFLICT (content): merge conflict in src/a.ts', 'Automatic merge failed; fix conflicts and then commit the result.', '%']))
      .toMatchObject({ reason: 'merge conflict', next: 'git status && git diff --name-only --diff-filter=U — resolve the conflict' });
    expect(diagnoseScreen(['% ls', 'src  test  docs', '%'])).toMatchObject({ ok: true, command: 'ls' });
  });
  test('git lock · missing node module · tsc error each answer their own next line', () => {
    expect(diagnoseScreen(['% git status', 'fatal: Unable to create \'/r/.git/index.lock\': File exists.', 'Another git process seems to be running', '%']))
      .toMatchObject({ reason: 'git lock' });
    expect(diagnoseScreen(['% node bin/run.js', "Error: Cannot find module 'yaml'", '%'])).toMatchObject({ reason: 'npm missing module', next: 'npm ls yaml — the dependency is missing' });
    expect(diagnoseScreen(['% npx tsc', 'src/a.ts(12,1): error TS2345: argument of type', '%'])).toMatchObject({ reason: 'typecheck error' });
  });
  test('an ok block (no error shape) answers ok:true — no diagnosis noise', () => {
    expect(diagnoseLastBlock({ command: 'ls', output: 'src\ntest' })).toEqual({ ok: true, command: 'ls', evidence: 'src\ntest' });
  });
});
