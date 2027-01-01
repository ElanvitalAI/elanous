import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clearReadiness, holdReadiness, readinessPending } from './inflight.js';

test('only the server whose own verdict was lost waits, and only until its hold ends', () => {
  const root = mkdtempSync(join(tmpdir(), 'readiness-pending-'));
  try {
    const t0 = 1_000_000;
    expect(readinessPending('a', root, t0)).toBe(false);
    holdReadiness(root, ['A'], 'probe-cut-off', t0, 300);
    holdReadiness(root, ['b'], 'verdict-write-failed', t0, 300);
    expect(['a', 'B', 'c'].map(h => readinessPending(h, root, t0 + 1))).toEqual([true, true, false]);
    // it comes back by itself one sweep later
    expect(readinessPending('a', root, t0 + 300_000)).toBe(false);
    // a written verdict clears it at once
    clearReadiness(root, ['B'], t0 + 1);
    expect(readinessPending('b', root, t0 + 2)).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an unreadable hold file holds nobody and says so as an event', () => {
  const root = mkdtempSync(join(tmpdir(), 'readiness-pending-'));
  try {
    mkdirSync(join(root, 'host-readiness'), { recursive: true });
    writeFileSync(join(root, 'host-readiness', 'pending.json'), '{bad');
    expect(readinessPending('any', root)).toBe(false);
    const events = join(root, 'host-readiness', 'events.jsonl');
    expect(existsSync(events) && readFileSync(events, 'utf8').includes('"pending-unreadable"')).toBe(true);
    // the next hold replaces the broken file instead of failing
    holdReadiness(root, ['x'], 'probe-cut-off', Date.now(), 300);
    expect(readinessPending('x', root)).toBe(true);
    rmSync(join(root, 'host-readiness', 'pending.json'));
    mkdirSync(join(root, 'host-readiness', 'pending.json'));
    expect(readinessPending('x', root)).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a probe hold counts only once the sweep that wrote it is gone', async () => {
  const { sweepEnded, sweepStarted } = await import('./inflight.js');
  const root = mkdtempSync(join(tmpdir(), 'readiness-pending-'));
  try {
    const me = { pid: process.pid, startedAtMs: 42 };
    sweepStarted(root, me);
    holdReadiness(root, ['a'], 'probe-cut-off', Date.now(), 300, me);
    expect(readinessPending('a', root)).toBe(false); // the running sweep keeps the last good verdict valid
    sweepEnded(root, me);
    expect(readinessPending('a', root)).toBe(true); // it ended without writing a's verdict
    holdReadiness(root, ['b'], 'verdict-write-failed', Date.now(), 300, me);
    sweepStarted(root, me);
    expect(readinessPending('b', root)).toBe(true); // a refused write counts at once
  } finally { rmSync(root, { recursive: true, force: true }); }
});
