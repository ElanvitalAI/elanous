// TEST-RUN-KILLED-LEFTOVERS: a run that is killed (a time limit, a server taken back) never reaches removeAtEnd, and what the preload
// made for it stayed for ever: on 2027-01-01 HQ held 1,521 and one own machine 1,900 sockets `eln-test-gh-<pid>.sock` at the top of
// /tmp, some sixty more a day. The next run on the machine removes those whose process is gone. Only names the caller's own pattern
// takes, with a process id in them, and only when no such process lives.
import { lstatSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/** Is a process with this id alive? One we may not signal (EPERM) is alive. */
export const processAlive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
};

/** Remove the entries of `dir` whose name matches `name` (group 1 = the process id of the run that made it) and whose run is gone.
 *  `olderThanMs` leaves young entries alone: a run in another container that shares the folder is alive though its process id is not seen here.
 *  Returns the names removed. A folder that cannot be read, or an entry that cannot be removed, is left for the next run. */
export function removeDeadRunLeftovers(dir: string, name: RegExp, o: { alive?: (pid: number) => boolean; /** leave what is younger than this */ olderThanMs?: number; now?: number } = {}): string[] {
  const alive = o.alive ?? processAlive, before = (o.now ?? Date.now()) - (o.olderThanMs ?? 0);
  let names: string[];
  try { names = readdirSync(dir); } catch { return []; }
  const removed: string[] = [];
  for (const n of names) {
    const pid = Number(name.exec(n)?.[1]);
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid || alive(pid)) continue;
    try { if (lstatSync(join(dir, n)).mtimeMs > before) continue; rmSync(join(dir, n), { recursive: true, force: true }); removed.push(n); } catch { /* the next run tries again */ }
  }
  return removed;
}
