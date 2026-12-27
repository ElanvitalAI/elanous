import { expect, test } from 'bun:test';
import { chmodSync, chownSync, lchownSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { userHomeDir } from '../instance/resolve.js';
import { appendLoopLog, ensureLoopLogsDir, LoopLogTargetError, openLoopLogFile } from './loop-log.js';

function withLinkedRoot(run: (stateRoot: string, target: string) => void): void {
  const fixture = mkdtempSync(join(userHomeDir(), 'loop-log-'));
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

test('rejects an owned linked target outside home but accepts an explicit directory there', () => {
  const outside = mkdtempSync(join(tmpdir(), 'loop-log-outside-'));
  const fixture = mkdtempSync(join(userHomeDir(), 'loop-log-alias-'));
  try {
    const target = realpathSync(outside);
    const link = join(fixture, 'state-link');
    symlinkSync(target, link);
    expect(() => ensureLoopLogsDir(link)).toThrow(/outside the current user's home/);
    expect(ensureLoopLogsDir(target)).toBe(join(target, 'loop-logs'));
  } finally {
    rmSync(fixture, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test('rejects a link or target owned by another user', () => {
  withLinkedRoot((stateRoot, target) => {
    const uid = process.geteuid!();
    if (uid === 0) { // not-policy: uid zero identifies a process able to create foreign-owned fixtures.
      const foreignUid = uid + 1; // not-policy: any different uid represents another owner in this fixture.
      chownSync(target, foreignUid, process.getegid!());
      expect(() => ensureLoopLogsDir(stateRoot)).toThrow(/owned by uid/);
      chownSync(target, uid, process.getegid!());
      lchownSync(stateRoot, foreignUid, process.getegid!());
      expect(() => ensureLoopLogsDir(stateRoot)).toThrow(/owned by uid/);
    } else {
      const foreignTarget = ['/', '/usr', '/etc'].find(path => lstatSync(path).uid !== uid);
      expect(foreignTarget).toBeDefined();
      rmSync(stateRoot);
      symlinkSync(foreignTarget!, stateRoot);
      expect(() => ensureLoopLogsDir(stateRoot)).toThrow(/owned by uid/);
      const foreignLink = ['/var', '/tmp', '/etc', '/bin', '/sbin'].find(path => {
        try { const stat = lstatSync(path); return stat.isSymbolicLink() && stat.uid !== uid; } catch { return false; }
      });
      if (foreignLink) expect(() => ensureLoopLogsDir(foreignLink)).toThrow(/owned by uid/);
    }
  });
});
