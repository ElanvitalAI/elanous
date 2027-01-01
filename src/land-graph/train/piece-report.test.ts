import { expect, test } from 'bun:test';
import { decodeRemoteRun } from '../../self-implement/gate-remote.js';
import { lastSuiteFile, readPiece } from './piece-report.js';

const decode = (rc: number, stderr: string) => readPiece(decodeRemoteRun({ rc, stdout: '', stderr }, 'abc', 'host', 1));

test('timeout and memory results retain the last complete file heading', () => {
  const output = 'src/first.test.ts:\n(pass) one\ntest/current.test.tsx:\n';
  expect(decode(97, output + '\n__GATE_REMOTE_INFRA=run-timeout\n')).toEqual({ state: 'unknown', why: 'remote-run-timeout; test file: test/current.test.tsx' });
  expect(decode(125, output + '\nCHECK_BOX_MEMORY limit exceeded\n').why).toContain('test file: test/current.test.tsx');
});

test('absent and broken headings remain unknown, never a guessed filename', () => {
  expect(lastSuiteFile('test/incomplete.test.ts:')).toBeUndefined();
  expect(lastSuiteFile('test/fake.test.ts: trailing text\n')).toBeUndefined();
  expect(decode(97, '\n__GATE_REMOTE_INFRA=run-timeout\n')).toEqual({ state: 'unknown', why: 'remote-run-timeout; test file: unknown' });
  expect(readPiece({ kind: 'infra', stage: 'ssh', reason: 'unread', stderr: 'test/old.test.ts:\n' })).toEqual({ state: 'unknown', why: 'unread' });
});
