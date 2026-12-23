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

/** Sum RSS for a root and all descendants from one host ps snapshot; missing root is unmeasured. */
export const processTreeRssBytes = (root: number, snapshot: string): number | null => processTreeRss(root, snapshot)?.bytes ?? null;

const TYPE_CHECK = /(?:^|\/)(?:tsgo|tsc(?:\.js)?|bun-check\.ts)$/;
/** Whether these first words of a command line start a type check. */
export const isTypeCheck = (argv: readonly string[]): boolean => argv.slice(0, 3).some(word => TYPE_CHECK.test(word));
/** The tree's memory, and the part of it type checks hold (`ps` rows that carry a fourth column, the command line). */
export function processTreeRss(root: number, snapshot: string): { bytes: number; checkBytes: number } | null {
  const rows = snapshot.split('\n').map((line) => /^\s*(\d+)\s+(\d+)\s+(\d+)(?:\s+(.*))?\s*$/.exec(line))
    .filter((row): row is RegExpExecArray => row !== null)
    .map((row) => ({ pid: Number(row[1]), parent: Number(row[2]), rss: Number(row[3]),
      check: isTypeCheck((row[4] ?? '').split(/\s+/, 3)) }));
  if (!rows.some((row) => row.pid === root)) return null;
  const included = new Set([root]);
  let previous = 0;
  while (included.size !== previous) {
    previous = included.size;
    for (const row of rows) if (included.has(row.parent)) included.add(row.pid);
  }
  const checks = new Set(rows.filter((row) => row.check && included.has(row.pid)).map((row) => row.pid));
  for (let size = -1; size !== checks.size;) { size = checks.size; for (const row of rows) if (checks.has(row.parent)) checks.add(row.pid); }
  const kb = (of: ReadonlySet<number>) => rows.reduce((sum, row) => sum + (of.has(row.pid) ? row.rss : 0), 0);
  return kb(included) > 0 ? { bytes: kb(included) * 1024, checkBytes: kb(checks) * 1024 } : null;
}
