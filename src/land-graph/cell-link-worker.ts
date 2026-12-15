// LAND-TICK-CELL-LINK-SWEEP-BUDGET — the post-merge cell-link sweep runs in its own process group under the sweep budget
// (graphs/loop-agents/land-steward/cell-auto.yaml sweep.budget_sec). The live ports (src/land-steward/cell-link-live.ts) do
// synchronous GitHub, SQLite and judge-butler work: 12-14 the judge context alone held the land tick 15–25 min after its
// body ended, so the land-graph trigger launched every ~40 min instead of every few minutes. The parent kills the worker's
// group at the deadline; the sweep checkpoints after each PR, so the next wake resumes after the last linked PR.
// Lives outside the supervisor roots (PLUGIN-FIRST-RATCHET): shared land-graph plumbing, no agent-specific logic.
import { fork } from 'node:child_process';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, setElanousConfigDir } from '../elanous-config-dir.js';
import { armHardDeadline } from '../kit/single-flight/index.js';
import { loadSweepBudgetMs } from './auto-cell.js';
import { sweepMainCellLinks, type SweepReport } from './main-cell-link.js';

// The live ports include synchronous GitHub, SQLite and judge work. Run them in
// a separate process group so a blocked port cannot hold the land tick open.
export async function runLiveCellSweep(stateRoot: string, dry: boolean): Promise<SweepReport> {
  const budgetMs = loadSweepBudgetMs();
  if (budgetMs === null) throw new Error('cell-auto policy requires a positive sweep.budget_sec');
  return await runCellSweepProcess([import.meta.path, stateRoot, String(dry), getElanousConfigDirOverride() ?? '',
    getElanousConfigDirOverrideSource() ?? 'programmatic', String(budgetMs)], budgetMs);
}

export function runCellSweepProcess([entry, ...args]: [string, ...string[]], budgetMs: number): Promise<SweepReport> {
  const deadline = performance.now() + budgetMs;
  return new Promise((resolve, reject) => {
    const group = process.platform !== 'win32';
    const child = fork(entry, args, { detached: group, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    let report: SweepReport | undefined;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (group && child.pid) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch { /* Already exited. */ }
    }, Math.max(0, deadline - performance.now()));
    child.on('message', message => { report = message as SweepReport; });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (timedOut) {
        resolve({ version: null, since: '', scanned: 0, rows: [], counts: {}, posted: [], error: 'wall-clock budget exhausted; resuming from checkpoint next wake' });
      } else if (code === 0 && report) {
        resolve(report);
      } else {
        reject(new Error(`cell-link sweep worker exited without a report (${signal ?? code})`));
      }
    });
  });
}

if (import.meta.main && process.send) {
  const [stateRoot, dry, configDir, source, budgetMs] = process.argv.slice(2);
  if (!stateRoot) throw new Error('cell-link sweep worker requires a state root');
  if (configDir) setElanousConfigDir(configDir, source === 'flag' ? 'flag' : 'programmatic');
  // The parent enforces the exact deadline; this watchdog also reaps a blocked
  // worker if an external kill takes the parent out before its timer fires.
  const disarm = armHardDeadline(Number(budgetMs), 0);
  try {
    const { liveSweepDeps } = await import('../land-steward/cell-link-live.js');
    const report = await sweepMainCellLinks(liveSweepDeps(stateRoot, { dry: dry === 'true' }));
    process.send(report, () => process.disconnect?.());
  } finally {
    disarm();
  }
}
