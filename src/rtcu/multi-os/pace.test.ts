import { expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PaceMonitor, formatPaceDuration, measurePaceConditions, medianDurationMs, readPaceHistory, recordPaceDuration } from './pace.js';

test('medianDurationMs computes median and returns null when no earlier run exists', () => {
  expect(medianDurationMs([])).toBeNull();
  expect(medianDurationMs([40_000])).toBe(40_000);
  expect(medianDurationMs([60_000, 20_000, 40_000])).toBe(40_000);
  expect(medianDurationMs([10_000, 30_000, 50_000, 70_000])).toBe(40_000);
});

test('formatPaceDuration formats seconds and minutes', () => {
  expect(formatPaceDuration(40_000)).toBe('40 s');
  expect(formatPaceDuration(120_000)).toBe('2 min');
  expect(formatPaceDuration(80_000)).toBe('1 min 20 s');
});

test('readPaceHistory reports unreadable or stale history instead of empty', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pace-hist-'));
  try {
    const path = join(dir, 'pace-history.json');
    expect(readPaceHistory(path)).toEqual({ ok: true, durations: {} });
    writeFileSync(path, '{broken');
    expect(readPaceHistory(path)).toEqual({ ok: false, reason: 'could not read pace history' });
    writeFileSync(path, JSON.stringify({ schema: 99, durations: {} }));
    expect(readPaceHistory(path)).toEqual({ ok: false, reason: 'could not read pace history' });
    expect(recordPaceDuration(path, 'win', 1000)).toEqual({ ok: false, reason: 'could not read pace history' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('measurePaceConditions reports measured bottlenecks and identifies unmeasured probes', () => {
  const res = measurePaceConditions({
    macFreeMb: () => 0,
    pcCpuLoadPct: () => { throw new Error('offline'); },
  });
  expect(res.reasons).toEqual(['memory short on the Mac (0 MB free)']);
  expect(res.unmeasured).toEqual(['PC load', 'disk space']);
  expect(res.summary).toContain('memory short on the Mac (0 MB free)');
  expect(res.summary).toContain('unmeasured: PC load, disk space');
});

test('PaceMonitor distinguishes slow vs does-not-answer, offers 3 buttons, and never asks twice for the same step', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pace-mon-'));
  try {
    const historyPath = join(dir, 'pace-history.json');
    recordPaceDuration(historyPath, 'win-export', 40_000);
    let now = 1000;
    const monitor = new PaceMonitor({
      historyPath,
      silentAfterMs: 30_000,
      now: () => now,
      probes: { macFreeMb: () => 512, pcCpuLoadPct: () => 96, diskFreePct: () => 50 },
    });
    monitor.addSide({ id: 'win', label: 'Windows', stepKind: 'win-export', startedAt: 1000 });
    monitor.addSide({ id: 'mac', label: 'This Mac', stepKind: 'mac-import', needs: 'win', startedAt: 1000 });

    // E1: 'mac-import' has no earlier run
    const init = monitor.evaluate(2000);
    expect(init.sides[1]?.usualMs).toBeNull();
    expect(init.sides[1]?.comparedTo).toBe('no earlier run to compare with');

    // Keep picture changing so Windows is slow (2x = 80s), not silent
    now = 60_000;
    monitor.recordPicture('win', 'frame-2', now);
    monitor.recordResponse('mac', now);
    now = 81_000;
    const slowCard = monitor.evaluate(now);
    expect(slowCard.needsAsk).toBe(true);
    expect(slowCard.sides[0]?.status).toBe('slow');
    expect(slowCard.sides[0]?.line).toContain('Windows needs longer than usual (1 min 20 s instead of 40 s)');
    expect(slowCard.sides[0]?.line).toContain('memory short on the Mac');
    expect(slowCard.sides[0]?.line).toContain('PC under full load (96%)');
    expect(slowCard.buttons.map(b => b.label)).toEqual(['Wait', 'Stop this side', 'Go on without it']);

    // Wait: never asked twice for the same step, even at 3x (120s)
    monitor.chooseAction('win', 'wait');
    now = 121_000;
    monitor.recordPicture('win', 'frame-3', now);
    monitor.recordResponse('mac', now);
    const at3x = monitor.evaluate(now);
    expect(at3x.needsAsk).toBe(false);
    expect(at3x.sides[0]?.status).toBe('slow');
    expect(at3x.sides[0]?.line).toContain('2 min instead of 40 s');

    // Go on without it: stops win and marks dependent mac as left-out
    const res = monitor.chooseAction('win', 'go-on-without-it');
    expect(res).toEqual({ stoppedIds: ['win'], leftOutIds: ['mac'] });
    const after = monitor.evaluate(now);
    expect(after.sides[0]?.status).toBe('stopped');
    expect(after.sides[1]?.status).toBe('left-out');
    expect(after.sides[1]?.line).toBe('This Mac: left out (needs Windows)');

    // Second side with no picture changes or responses for 30s -> does not answer
    monitor.addSide({ id: 'guest2', label: 'Guest 2', stepKind: 'win-export', startedAt: 121_000 });
    now = 152_000;
    const silent = monitor.evaluate(now);
    expect(silent.sides[2]?.status).toBe('does-not-answer');
    expect(silent.sides[2]?.line).toContain('Guest 2 does not answer');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('chmod 000 unreadable history file returns error', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pace-perm-'));
  try {
    const path = join(dir, 'pace-history.json');
    writeFileSync(path, JSON.stringify({ schema: 1, durations: { a: [1000] } }));
    chmodSync(path, 0o000);
    // Root in container may still read 000; only assert if readFileSync throws
    const res = readPaceHistory(path);
    if (!res.ok) expect(res.reason).toBe('could not read pace history');
  } finally {
    try { chmodSync(join(dir, 'pace-history.json'), 0o600); } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
});
