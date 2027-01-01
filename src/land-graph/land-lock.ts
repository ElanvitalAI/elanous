import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const landHome = (stateRoot: string) => join(stateRoot, 'land-graph');

/** A dead holder can be replaced; an unreadable pid falls back to the 60-minute age rule. */
export function lockHolderAlive(raw: string, isAlive: (pid: number) => boolean = pidAlive): boolean | null {
  const pid = Number(raw.trim());
  return Number.isInteger(pid) && pid > 0 ? isAlive(pid) : null;
}
export const pidAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };

/** `file` is the lock's name under <stateRoot>/land-graph. */
export function acquireLock(stateRoot: string, nowMs = Date.now(), isAlive: (pid: number) => boolean = pidAlive, file = 'tick.lock'): (() => void) | null {
  mkdirSync(landHome(stateRoot), { recursive: true });
  const p = join(landHome(stateRoot), file);
  try {
    if (existsSync(p)) {
      let holder: boolean | null = null;
      try { holder = lockHolderAlive(readFileSync(p, 'utf8'), isAlive); } catch { holder = null; }
      if (holder === false || (holder === null && nowMs - statSync(p).mtimeMs > 60 * 60_000)) rmSync(p, { force: true });
    }
    const fd = openSync(p, 'wx'); writeFileSync(fd, String(process.pid)); closeSync(fd);
    return () => rmSync(p, { force: true });
  } catch { return null; }
}
