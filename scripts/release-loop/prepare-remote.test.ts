import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareRemote } from './prepare-remote.js';

test('build-started non-A158 failures try every host and retain both failure logs', () => {
  const root = mkdtempSync(join(tmpdir(), 'prepare-remote-build-failures-'));
  const out = join(root, 'release.json');
  const hosts = ['host-one', 'host-two'];
  try {
    const result = prepareRemote({
      version: '0.4.31',
      sha: 'a'.repeat(40),
      out,
      hosts,
      mirror: '~/mirror',
      exec: (command, args) => {
        if (command === 'ssh') {
          const host = args[4];
          return { status: 1, stdout: `PREPARE_REMOTE_DIR=/tmp/prepare-${host}\n`, stderr: 'PREPARE_REMOTE_BUILD_STARTED=1\nnon-A158 build failure\n' };
        }
        expect(command).toBe('rsync');
        const source = args.at(-2)!;
        const destination = args.at(-1)!;
        writeFileSync(destination, `error: build failed on ${source.split(':', 1)[0]}\n`);
        return { status: 0, stdout: '', stderr: '' };
      },
      log: () => {},
    });

    expect(result.ok).toBe(false);
    expect(result.attempts).toHaveLength(2);
    expect(result.attempts.map((attempt) => attempt.host)).toEqual(hosts);
    expect(result.attempts.every((attempt) => attempt.outcome === 'prepare-failed')).toBe(true);
    expect(result.attempts.map((attempt) => readFileSync(attempt.detail.match(/log=(.+)$/u)![1], 'utf8').trim()))
      .toEqual(['error: build failed on host-one', 'error: build failed on host-two']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('matching build diagnostics retain readable log paths on both attempts', () => {
  const root = mkdtempSync(join(tmpdir(), 'prepare-repeat-logs-'));
  try {
    const result = prepareRemote({ version: '0.4.31', sha: 'a'.repeat(40), out: join(root, 'prep'), hosts: ['one', 'two', 'three'], mirror: '/mirror', log: () => {},
      exec: (cmd, args, input) => {
        if (cmd === 'ssh') {
          if (input?.includes('worktree remove')) return { status: 0, stdout: '', stderr: '' };
          return { status: 1, stdout: `PREPARE_REMOTE_DIR=/tmp/${args[4]}\n`, stderr: 'PREPARE_REMOTE_BUILD_STARTED=1\n' };
        }
        writeFileSync(args.at(-1)!, 'error: build broken\n');
        return { status: 0, stdout: '', stderr: '' };
      } });
    expect(result.ok).toBe(false);
    expect(result.attempts.map(a => a.host)).toEqual(['one', 'two']);
    expect(result.attempts.map(a => readFileSync(/log=(.+)$/u.exec(a.detail)![1]!, 'utf8'))).toEqual(['error: build broken\n', 'error: build broken\n']);
    expect(result.attempts[1]!.detail).toContain('same build error on one and two: error: build broken');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('matching build diagnostics stop before the third host and name both hosts', () => {
  for (const lines of [
    ['error TS2322: wrong type', 'error TS2322: wrong type'],
    ['(fail) suite > test', '(fail) suite > test'],
    ['/tmp/elanous-prepare-aaa/src/a.ts: error TS2322 10:01:02 10ms', '/tmp/elanous-prepare-bbb/src/a.ts: error TS2322 11:02:03 20ms'],
  ]) {
    const root = mkdtempSync(join(tmpdir(), 'prepare-repeat-'));
    const asked: string[] = []; const logs: string[] = [];
    try {
      const result = prepareRemote({ version: '0.4.31', sha: 'a'.repeat(40), out: join(root, 'prep'), hosts: ['one', 'two', 'three'], mirror: '/mirror', log: l => logs.push(l),
        exec: (cmd, args, input) => {
          if (cmd === 'ssh') {
            if (input?.includes('worktree remove')) return { status: 0, stdout: '', stderr: '' };
            asked.push(args[4]!);
            return { status: 1, stdout: `PREPARE_REMOTE_DIR=/tmp/${args[4]}\n`, stderr: 'PREPARE_REMOTE_BUILD_STARTED=1\n' };
          }
          writeFileSync(args.at(-1)!, lines[args.at(-2)!.startsWith('one:') ? 0 : 1]!);
          return { status: 0, stdout: '', stderr: '' };
        } });
      expect(result.ok).toBe(false);
      expect(asked).toEqual(['one', 'two']);
      expect(JSON.stringify(result)).toContain(lines[1]!);
      expect(logs.join('\n')).toContain(`one and two: ${lines[1]}`);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});
