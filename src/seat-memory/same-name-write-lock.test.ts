import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  acquireSameNameWriteLock,
  findSeatMemory,
  readSeatMemoryIndex,
  saveSeatMemory,
  seatMemoryFileName,
  type SeatMemorySaveResult,
} from './seat-memory.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('MEMORY-SAME-NAME-WRITE-LOCK', () => {
  test('concurrent same-name save reports explicit conflict (0 false success) and leaves 0 body/index drift', () => {
    const dir = mkdtempSync(join(tmpdir(), 'seat-mem-lock-'));
    temps.push(dir);
    const contenderBox: { result: SeatMemorySaveResult | null } = { result: null };

    const winner = saveSeatMemory(
      {
        name: 'shared-card',
        description: 'winner description alpha',
        type: 'feedback',
        body: 'winner body alpha',
      },
      dir,
      'OP',
      {
        origin: 'writer-1',
        onLockAcquired: () => {
          // Contending writer attempts to save the exact same `name` while writer-1 holds the kernel lock
          contenderBox.result = saveSeatMemory(
            {
              name: 'shared-card',
              description: 'loser description beta',
              type: 'feedback',
              body: 'loser body beta',
            },
            dir,
            'OP',
            { origin: 'writer-2' },
          );
        },
      },
    );

    expect(winner.ok).toBe(true);
    const contendingResult = contenderBox.result;
    expect(contendingResult).not.toBeNull();
    expect(contendingResult?.ok).toBe(false);
    if (contendingResult && !contendingResult.ok) {
      expect(contendingResult.code).toBe('conflict');
      expect(contendingResult.conflict).toBe(true);
    }

    // Lockfile is cleaned up after winner completes
    const file = seatMemoryFileName('shared-card');
    expect(existsSync(join(dir, `.lock.${file}`))).toBe(false);

    // Body file and MEMORY.md index match winner with 0 drift
    const stored = findSeatMemory(dir, 'shared-card');
    expect(stored?.description).toBe('winner description alpha');
    expect(stored?.body).toBe('winner body alpha');
    const index = readSeatMemoryIndex(dir);
    expect(index).toContain('winner description alpha');
    expect(index).not.toContain('loser description beta');
  });

  test('concurrent saves on DIFFERENT names do not block each other', () => {
    const dir = mkdtempSync(join(tmpdir(), 'seat-mem-diff-'));
    temps.push(dir);
    const secondBox: { result: SeatMemorySaveResult | null } = { result: null };

    const first = saveSeatMemory(
      { name: 'card-alpha', description: 'alpha desc', type: 'feedback', body: 'alpha body' },
      dir,
      'OP',
      {
        origin: 'writer-a',
        onLockAcquired: () => {
          secondBox.result = saveSeatMemory(
            { name: 'card-beta', description: 'beta desc', type: 'feedback', body: 'beta body' },
            dir,
            'OP',
            { origin: 'writer-b' },
          );
        },
      },
    );

    expect(first.ok).toBe(true);
    expect(secondBox.result?.ok).toBe(true);
    expect(findSeatMemory(dir, 'card-alpha')?.body).toBe('alpha body');
    expect(findSeatMemory(dir, 'card-beta')?.body).toBe('beta body');
  });

  test('reclaims stale lock owned by confirmed dead PID, never steals lock owned by live PID', () => {
    const dir = mkdtempSync(join(tmpdir(), 'seat-mem-stale-'));
    temps.push(dir);
    const file = seatMemoryFileName('stale-card');
    const lockPath = join(dir, `.lock.${file}`);

    // Dead PID (99999999) -> reclaimed cleanly
    writeFileSync(lockPath, JSON.stringify({ pid: 99_999_999, holder: 'crashed-proc', acquiredAt: '2026-12-01T00:00:00Z' }));
    const reclaimed = acquireSameNameWriteLock(dir, file, { holder: 'fresh-writer' });
    expect(reclaimed.acquired).toBe(true);
    if (reclaimed.acquired) {
      // Live lock held -> second acquire reports conflict without stealing
      const blocked = acquireSameNameWriteLock(dir, file, { holder: 'contender' });
      expect(blocked.acquired).toBe(false);
      if (!blocked.acquired) expect(blocked.conflict).toBe(true);
      reclaimed.release();
    }
  });
});
