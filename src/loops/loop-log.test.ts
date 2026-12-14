import { expect, test } from 'bun:test';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendLoopLog, ensureLoopLogsDir, LoopLogTargetError, openLoopLogFile } from './loop-log.js';

function withLinkedRoot(run: (stateRoot: string, target: string) => void): void {
  const fixture = mkdtempSync(join(tmpdir(), 'loop-log-'));
  try {
    const target = join(realpathSync(fixture), 'state');
    const stateRoot = join(fixture, 'state-link');
    mkdirSync(target, { mode: 0o700 });
    symlinkSync(target, stateRoot);
    run(stateRoot, target);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

test('creates loop-logs at the real path of an owned state root symlink', () => {
  withLinkedRoot((stateRoot, target) => {
    const dir = join(target, 'loop-logs');
    expect(ensureLoopLogsDir(stateRoot)).toBe(dir);
    expect(ensureLoopLogsDir(`${stateRoot}/`)).toBe(dir);
    expect(lstatSync(dir).isDirectory()).toBe(true);
  });
});

test('rejects a linked state root with a group-writable target', () => {
  withLinkedRoot((stateRoot, target) => {
    chmodSync(target, 0o770);
    expect(() => ensureLoopLogsDir(stateRoot)).toThrow(/writable by group\/others/);
  });
});

test('rejects a linked loop-logs leaf under a linked state root', () => {
  withLinkedRoot((stateRoot, target) => {
    const leaf = join(target, 'loop-logs');
    symlinkSync(target, leaf);
    expect(() => ensureLoopLogsDir(stateRoot)).toThrow(`${leaf} is not a real directory`);
  });
});

test('rejects a symlink log file when opening it for append', () => {
  withLinkedRoot((_stateRoot, target) => {
    const dir = ensureLoopLogsDir(target);
    const file = join(target, 'existing');
    const log = join(dir, 'elanous-loop-job.log');
    writeFileSync(file, '');
    symlinkSync(file, log);
    expect(() => openLoopLogFile(log)).toThrow(LoopLogTargetError);
  });
});

test('still creates a missing state root', () => {
  withLinkedRoot((_stateRoot, target) => {
    const missing = join(target, 'missing');
    expect(ensureLoopLogsDir(missing)).toBe(join(missing, 'loop-logs'));
  });
});

test('appends through a linked root and returns the configured log path', () => {
  withLinkedRoot((stateRoot, target) => {
    expect(appendLoopLog('job', 'entry\n', stateRoot)).toBe(join(stateRoot, 'loop-logs', 'elanous-loop-job.log'));
    expect(readFileSync(join(target, 'loop-logs', 'elanous-loop-job.log'), 'utf8')).toBe('entry\n');
  });
});
