// A note that the background service is down ON PURPOSE for a short while: an update, an install, a service re-registration.
// The desktop app starts a dead service again by itself; on Windows a start in the middle of an update locks the files being
// replaced or brings the old release back. Writer: holdService() before the stop, release() at the end. Reader: serviceHeld().
// A writer that died, or a note past its limit, holds nothing (graphs/policies/update-all.yaml service_hold_max_ms).
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import policy from '../../graphs/policies/update-all.yaml';

export const SERVICE_HOLD_DIR = 'service-hold';
export const serviceHoldMaxMs = (policy as { service_hold_max_ms: number }).service_hold_max_ms;

const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
};

/** Never throws: a note that cannot be written must not stop an update. */
export function holdService(configDir: string, reason: string, now: () => number = Date.now, pid = process.pid): () => void {
  const dir = join(configDir, SERVICE_HOLD_DIR);
  const file = join(dir, `${pid}-${randomUUID()}.json`);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // ps1-encoding: not-ps1 service hold JSON
    writeFileSync(file, JSON.stringify({ pid, reason, until: now() + serviceHoldMaxMs }), { mode: 0o600 });
  } catch { return () => {}; }
  return () => { try { rmSync(file, { force: true }); } catch { /* its process ends or its limit passes */ } };
}

export function serviceHoldReason(configDir: string, now: () => number = Date.now, isAlive: (pid: number) => boolean = alive): string | null {
  const dir = join(configDir, SERVICE_HOLD_DIR);
  let names: string[];
  try { names = readdirSync(dir); } catch { return null; }
  let reason: string | null = null;
  for (const name of names.filter(name => name.endsWith('.json'))) {
    try {
      const note = JSON.parse(readFileSync(join(dir, name), 'utf8')) as { pid?: unknown; until?: unknown; reason?: unknown };
      const left = typeof note.until === 'number' ? note.until - now() : 0;
      // A clock set back must not hold the service for longer than the limit either.
      if (Number.isInteger(note.pid) && left > 0 && left <= serviceHoldMaxMs && isAlive(note.pid as number)) {
        const current = typeof note.reason === 'string' ? note.reason : '';
        if (reason === null || current === 'move-to-wsl' || current === 'return-to-windows') reason = current;
        continue;
      }
      rmSync(join(dir, name), { force: true });
    } catch { /* being written or removed right now: the next look decides */ }
  }
  return reason;
}

export function serviceHeld(configDir: string, now: () => number = Date.now, isAlive: (pid: number) => boolean = alive): boolean {
  return serviceHoldReason(configDir, now, isAlive) !== null;
}
