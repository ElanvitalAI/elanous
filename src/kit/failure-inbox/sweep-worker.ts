import { fork } from 'node:child_process';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, setElanousConfigDir } from '../../elanous-config-dir.js';
import { armHardDeadline } from '../single-flight/index.js';
import { readJson } from '../homeostasis/ledger.js';
import { sweepFailures, sweepPolicy } from './index.js';

type Report = Awaited<ReturnType<typeof sweepFailures>>;
// Synchronous graph/file/SQLite work cannot be interrupted on its own event loop.
// Own and reap the whole process group, as the existing cell-link sweep does.
export function runFailureSweep(root: string, now: number): Promise<Report> {
  const budgetMs = sweepPolicy(root).budgetSec * 1000;
  return new Promise((resolve, reject) => {
    const group = process.platform !== 'win32';
    const child = fork(import.meta.path, [root, String(now), getElanousConfigDirOverride() ?? '',
      getElanousConfigDirOverrideSource() ?? 'programmatic', String(budgetMs)],
    { detached: group, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    let report: Report | undefined, timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { if (group && child.pid) process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch { /* exited */ }
    }, budgetMs);
    child.on('message', message => { report = message as Report; });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (timedOut) {
        const saved = readJson<Report & { at: string }>(join(root, 'failure-inbox-sweep.json'));
        const current = saved?.at === new Date(now).toISOString() ? saved : null;
        const processed = current?.processed ?? 0, eligible = current?.eligible ?? 0;
        resolve({ status: 'partial', processed, eligible, open: current?.open ?? 0, skipped: current?.skipped ?? 0, over: current?.over ?? 0,
          elapsedMs: budgetMs, goalQueue: current?.goalQueue ?? null, line: `sweep: partial ${processed}/${current ? eligible : '?'} (wall budget)` });
      } else if (code === 0 && report) resolve(report);
      else reject(Error(`Failure sweep worker exited without a report (${signal ?? code})`));
    });
  });
}
if (import.meta.main && process.send) {
  const [root, now, config, source, budgetMs] = process.argv.slice(2);
  if (config) setElanousConfigDir(config, source === 'flag' ? 'flag' : 'programmatic');
  const disarm = armHardDeadline(Number(budgetMs), 0);
  try { process.send(await sweepFailures(root!, Number(now)), () => process.disconnect?.()); }
  finally { disarm(); }
}
