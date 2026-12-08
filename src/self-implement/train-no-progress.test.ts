import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTrainNoProgressDetector, probeInheritedQueueLockHolder } from './train-no-progress.js';

const oneMinMs = 60_000;
const T0 = Date.parse('2026-12-08T04:00:00.000Z');
const stallWindow = 20; // 출처: TRAIN-NO-PROGRESS-20M-DETECT (20분 무진행 계약)

function makeProcFixture(baseDir: string, opts: { lockPath: string; servePid: number; childPid: number }) {
  const procRoot = join(baseDir, 'proc');
  const serveFdDir = join(procRoot, String(opts.servePid), 'fd');
  const childFdDir = join(procRoot, String(opts.childPid), 'fd');
  mkdirSync(serveFdDir, { recursive: true });
  mkdirSync(childFdDir, { recursive: true });
  writeFileSync(opts.lockPath, '');
  writeFileSync(join(procRoot, String(opts.childPid), 'status'), `Name:\tgit\nPPid:\t${opts.servePid}\n`);
  symlinkSync(opts.lockPath, join(serveFdDir, '7'));
  symlinkSync(opts.lockPath, join(childFdDir, '7'));
  return procRoot;
}

test('synthetic-clock contract covers the 20m boundary, deduplication, and landing reset with inherited lock PID', () => {
  const dir = mkdtempSync(join(tmpdir(), 'train-no-progress-'));
  try {
    const lockPath = join(dir, 'land-train.queue.lk');
    const procRoot = makeProcFixture(dir, { lockPath, servePid: 4100, childPid: 4199 });
    const lockEvidence = probeInheritedQueueLockHolder({ lockPath, servePid: 4100, procRoot });
    expect(lockEvidence).toEqual({
      path: lockPath,
      held: true,
      holderPid: 4199,
      inheritedFromPid: 4100,
      fd: '7',
    });

    const detector = createTrainNoProgressDetector();
    const serveEvent = { event: 'train.serve-pick', at: new Date(T0 + 5 * oneMinMs).toISOString(), pid: 4100 };

    // Just before the 20-minute boundary (19m59.999s): no incident.
    const beforeBoundary = detector.evaluate({
      nowMs: T0 + 20 * oneMinMs - 1,
      thresholdMin: stallWindow,
      queued: 3,
      lastLandingAtMs: T0,
      serveEvent,
      queueLock: lockEvidence,
    });
    expect(beforeBoundary.stalled).toBe(false);
    expect(beforeBoundary.emittedIncident).toBeNull();

    // At the exact 20-minute boundary: emits one incident containing last serve event + inherited lock-holder PID.
    const atBoundary = detector.evaluate({
      nowMs: T0 + 20 * oneMinMs,
      thresholdMin: stallWindow,
      queued: 3,
      lastLandingAtMs: T0,
      serveEvent,
      queueLock: lockEvidence,
    });
    expect(atBoundary.stalled).toBe(true);
    expect(atBoundary.deduplicated).toBe(false);
    expect(atBoundary.emittedIncident).not.toBeNull();
    expect(atBoundary.emittedIncident!.serveEvent).toEqual(serveEvent);
    expect(atBoundary.emittedIncident!.queueLock?.holderPid).toBe(4199);
    expect(atBoundary.emittedIncident!.queueLock?.inheritedFromPid).toBe(4100);
    expect(atBoundary.emittedIncident!.detail).toContain('train.serve-pick');
    expect(atBoundary.emittedIncident!.detail).toContain('4199');
    expect(atBoundary.emittedIncident!.detail).toContain('serve:4100');

    // Subsequent tick at 25m deduplicates: stays stalled without opening a duplicate incident.
    const repeatTick = detector.evaluate({
      nowMs: T0 + 25 * oneMinMs,
      thresholdMin: stallWindow,
      queued: 3,
      lastLandingAtMs: T0,
      serveEvent,
      queueLock: lockEvidence,
    });
    expect(repeatTick.stalled).toBe(true);
    expect(repeatTick.deduplicated).toBe(true);
    expect(repeatTick.emittedIncident).toBeNull();
    expect(repeatTick.activeIncident?.id).toBe(atBoundary.emittedIncident!.id);

    // A new landing at T0 + 26m resets the active incident and restarts the 20m clock.
    const landingReset = detector.evaluate({
      nowMs: T0 + 27 * oneMinMs,
      thresholdMin: stallWindow,
      queued: 2,
      lastLandingAtMs: T0 + 26 * oneMinMs,
      serveEvent: { event: 'train.serve-landed', at: new Date(T0 + 26 * oneMinMs).toISOString(), pid: 4100 },
      queueLock: { path: lockPath, held: false, holderPid: null },
    });
    expect(landingReset.stalled).toBe(false);
    expect(landingReset.reset).toBe(true);
    expect(landingReset.resolvedIncident?.id).toBe(atBoundary.emittedIncident!.id);
    expect(landingReset.activeIncident).toBeNull();

    // 19m after the new landing (T0 + 45m) stays below boundary; 20m after (T0 + 46m) opens episode #2.
    const secondBefore = detector.evaluate({
      nowMs: T0 + 45 * oneMinMs,
      thresholdMin: stallWindow,
      queued: 2,
      lastLandingAtMs: T0 + 26 * oneMinMs,
      serveEvent,
      queueLock: lockEvidence,
    });
    expect(secondBefore.stalled).toBe(false);
    expect(secondBefore.emittedIncident).toBeNull();

    const secondEpisode = detector.evaluate({
      nowMs: T0 + 46 * oneMinMs,
      thresholdMin: stallWindow,
      queued: 2,
      lastLandingAtMs: T0 + 26 * oneMinMs,
      serveEvent,
      queueLock: lockEvidence,
    });
    expect(secondEpisode.stalled).toBe(true);
    expect(secondEpisode.emittedIncident?.id).not.toBe(atBoundary.emittedIncident!.id);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('empty queue is never flagged stalled and invalid threshold fails closed', () => {
  const detector = createTrainNoProgressDetector();
  const emptyQueue = detector.evaluate({
    nowMs: T0 + 60 * oneMinMs,
    thresholdMin: stallWindow,
    queued: 0,
    lastLandingAtMs: T0,
    serveEvent: null,
    queueLock: null,
  });
  expect(emptyQueue.stalled).toBe(false);
  expect(emptyQueue.emittedIncident).toBeNull();
  expect(() =>
    detector.evaluate({
      nowMs: T0,
      thresholdMin: 0,
      queued: 1,
      lastLandingAtMs: T0,
      serveEvent: null,
      queueLock: null,
    }),
  ).toThrow();
});
