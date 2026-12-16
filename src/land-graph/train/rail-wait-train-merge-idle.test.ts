import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';
import { withTrainMergeLock } from './upgrade-handoff.js';

test('parallel trains serialize their merge steps', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'train-merge-'));
  try {
    const events: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    let entered!: () => void;
    const firstEntered = new Promise<void>(r => { entered = r; });
    const options = { retryMs: 10, timeoutMs: 1000 }; // 출처: #46600 fixture — five retry intervals during the 50 ms hold, 20× that hold before timeout.
    const first = withTrainMergeLock(join(dir, 'lock'), async () => {
      events.push('first start'); entered(); await gate; events.push('first end');
    }, options);
    await firstEntered;
    const second = withTrainMergeLock(join(dir, 'lock'), async () => { events.push('second start'); }, options);
    await Bun.sleep(50);
    expect(events).toEqual(['first start']);
    release();
    const [firstResult, secondResult] = await Promise.all([first, second]);
    expect(firstResult.ok && secondResult.ok).toBe(true);
    expect(events).toEqual(['first start', 'first end', 'second start']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a delayed retry does not start landing after the merge deadline', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'train-merge-late-'));
  const file = join(dir, 'lock');
  const release = tryAdvisoryFileLock(file);
  try {
    if (!release) throw new Error('Expected an uncontended fixture lock');
    let time = 0;
    let started = false;
    const result = await withTrainMergeLock(file, async () => { started = true; }, {
      retryMs: 10, timeoutMs: 20, // 출처: #46600 fixture — deadline is two retry intervals.
      now: () => time,
      sleep: async ms => {
        expect(ms).toBe(10);
        release();
        time = 21; // Wake one millisecond after the deadline with the lock available.
      },
    });
    expect(time).toBe(21);
    expect(result).toEqual({ ok: false, reason: 'deadline' });
    expect(started).toBe(false);
    const reacquired = tryAdvisoryFileLock(file);
    reacquired?.();
    expect(reacquired).not.toBeNull();
  } finally {
    release?.();
    rmSync(dir, { recursive: true, force: true });
  }
});
