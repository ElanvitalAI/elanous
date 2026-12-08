import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTrainNoProgressDetector, probeInheritedQueueLockHolder } from '../../../self-implement/train-no-progress.js';
import type { SimWorldScenario } from '../types.js';

const MINUTE_MS = 60_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NO-PROGRESS-DETECTOR',
  title: 'Twenty minutes without landings produces one evidence-bearing incident',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, `no-progress-s${ctx.seed}-`));
    try {
      const servePid = 5100 + ctx.seed;
      const holderPid = 5200 + ctx.seed;
      const lockPath = join(dir, 'land-train.queue.lk');
      const procRoot = join(dir, 'proc');
      mkdirSync(join(procRoot, String(servePid), 'fd'), { recursive: true });
      mkdirSync(join(procRoot, String(holderPid), 'fd'), { recursive: true });
      writeFileSync(lockPath, '');
      writeFileSync(join(procRoot, String(holderPid), 'status'), `Name:\tgit\nPPid:\t${servePid}\n`);
      symlinkSync(lockPath, join(procRoot, String(servePid), 'fd', '8'));
      symlinkSync(lockPath, join(procRoot, String(holderPid), 'fd', '8'));

      const queueLock = probeInheritedQueueLockHolder({ lockPath, servePid, procRoot });
      if (!queueLock.held || queueLock.holderPid !== holderPid || queueLock.inheritedFromPid !== servePid) {
        return {
          ok: false,
          reason: 'Inherited queue-lock holder PID was not resolved from /proc fd tree',
          diff: JSON.stringify(queueLock),
        };
      }

      const detector = createTrainNoProgressDetector();
      const baseMs = Date.parse('2026-12-08T04:00:00.000Z') + ctx.seed * MINUTE_MS;
      const serveAt = new Date(baseMs + 4 * MINUTE_MS).toISOString();
      const serveEvent = { event: 'train.serve-pick', at: serveAt, pid: servePid };

      ctx.recorder.step('below-20m');
      const r19 = detector.evaluate({
        nowMs: baseMs + 19 * MINUTE_MS,
        thresholdMin: 20,
        queued: 4,
        lastLandingAtMs: baseMs,
        serveEvent,
        queueLock,
      });

      ctx.recorder.step('at-20m');
      const r20 = detector.evaluate({
        nowMs: baseMs + 20 * MINUTE_MS,
        thresholdMin: 20,
        queued: 4,
        lastLandingAtMs: baseMs,
        serveEvent,
        queueLock,
      });

      ctx.recorder.step('dedupe-25m');
      const r25 = detector.evaluate({
        nowMs: baseMs + 25 * MINUTE_MS,
        thresholdMin: 20,
        queued: 4,
        lastLandingAtMs: baseMs,
        serveEvent,
        queueLock,
      });

      ctx.recorder.step('reset-on-landing');
      const reset = detector.evaluate({
        nowMs: baseMs + 27 * MINUTE_MS,
        thresholdMin: 20,
        queued: 2,
        lastLandingAtMs: baseMs + 26 * MINUTE_MS,
        serveEvent: { event: 'train.serve-landed', at: new Date(baseMs + 26 * MINUTE_MS).toISOString(), pid: servePid },
        queueLock: { path: lockPath, held: false, holderPid: null },
      });

      ctx.recorder.event('train.no-progress-contract', {
        seed: ctx.seed,
        r19Stalled: r19.stalled,
        r20IncidentId: r20.emittedIncident?.id ?? null,
        r20Detail: r20.emittedIncident?.detail ?? null,
        r25Deduplicated: r25.deduplicated,
        r25Emitted: r25.emittedIncident !== null,
        resetCleared: reset.reset && reset.activeIncident === null,
      });

      if (
        r19.stalled ||
        r19.emittedIncident !== null ||
        !r20.stalled ||
        !r20.emittedIncident ||
        !r20.emittedIncident.detail.includes('train.serve-pick') ||
        !r20.emittedIncident.detail.includes(String(holderPid)) ||
        !r25.deduplicated ||
        r25.emittedIncident !== null ||
        !reset.reset ||
        reset.activeIncident !== null
      ) {
        return {
          ok: false,
          reason: 'No-progress detector contract failed',
          diff: JSON.stringify({ r19, r20, r25, reset }),
        };
      }
      return { ok: true };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
