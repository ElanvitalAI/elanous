// ONE-KILL (WORKER-UNIFY §2-3) — the two read/kill helpers terminateTree (src/shell-primitive/terminate-tree.ts) needs
// from the OS, kept outside src/shell-primitive so that directory still has one process gateway (spawn-gateway-ast).
//   · readProcessTable — `pid ppid start` rows (`ps -eo pid=,ppid=,lstart=`) for the descendants snapshot (read-only);
//     the start time is the process identity terminateTree uses against pid reuse.
//   · runTaskkill      — Windows tree kill of one exact pid (`taskkill /PID <pid> /T [/F]`). Never a pattern.
import { execFileSync, spawnSync } from 'node:child_process';

export function readProcessTable(): string {
  return execFileSync('ps', ['-eo', 'pid=,ppid=,lstart='], { encoding: 'utf8' });
}

export function runTaskkill(pid: number, force: boolean): { ok: boolean; missing?: boolean; error?: string } {
  if (!Number.isInteger(pid) || pid <= 1) return { ok: false, error: 'unsafe pid' };
  const run = spawnSync('taskkill', ['/PID', String(pid), '/T', ...(force ? ['/F'] : [])], { windowsHide: true, encoding: 'utf8' });
  if (run.error) {
    const code = (run.error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' ? { ok: false, missing: true } : { ok: false, error: code ?? String(run.error) };
  }
  // 128 = «process not found» — already gone is success.
  return run.status === 0 || run.status === 128 ? { ok: true } : { ok: false, error: `taskkill exit ${run.status}` };
}
