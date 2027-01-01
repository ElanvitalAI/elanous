import { lastFullRoundAt, readTickRecord, writeTickRecord, type TickProgress, type WatchdogInput } from './progress.js';

self.addEventListener('message', ({ data }: MessageEvent<WatchdogInput>) => {
  const state = new Int32Array(data.state);
  setTimeout(() => {
    if (Atomics.compareExchange(state, 0, 0, 2) !== 0) return;
    try {
      const row = readTickRecord<TickProgress>(data.file);
      const progress = row?.startedAt === data.startedAt && row.pid === process.pid ? row : undefined;
      const at = Date.now();
      const phase = progress?.phase ?? 'boot';
      const phases = { ...progress?.phases };
      if (progress) phases[phase] = (phases[phase] ?? 0) + Math.max(0, (at - progress.enteredAt) / 1000);
      writeTickRecord(data.report, {
        at: new Date(at).toISOString(), partial: true, deferred: [phase], killedBy: 'wall-watchdog',
        watchdogStartedAt: data.startedAt, fullAt: lastFullRoundAt(data.report, data.startedAt),
        ...(data.prevKilled ? { prevKilled: data.prevKilled } : {}),
        ...(progress?.observations ? { collectEvidence: progress.observations } : {}),
        budget: { phases, tickSec: (at - data.startedAt) / 1000, ...(progress?.sub === undefined ? {} : { sub: progress.sub }) },
      }, 'watchdog');
    } finally {
      // Bun's Worker exit is thread-local. Signal our own process after the atomic report.
      process.kill(process.pid, 'SIGKILL');
    }
  }, Math.max(0, data.deadlineMs - Date.now()));
});
