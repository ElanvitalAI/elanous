/**
 * LAND-DECIDE-SLOW-PR (0.4.16 P0 · OP 12-15 02:5x) — a receipt host whose ssh could not connect is remembered as down ACROSS land
 * ticks, not only inside one tick process.
 *
 * S: 12-15 02:53 KST the land tick parked 27 decisions «decide budget 180 s spent» (60 such rows in the hour). Its slowest decisions
 *    were one ssh connect timeout each: #44424 read its focused raw on spot-aws-12142309-1e56aea5 (a deleted spot VM) for 10.1 s ·
 *    #42626 read its receipt source on gcp4 (a retired host) for 10.2 s — every tick, because receipt-evidence.ts remembered a dead
 *    host only for the rest of its own process and each tick is a new process; a host the guardian ledger no longer lists is not
 *    ruled out (hostUnavailable unknown = allow).
 * A: one small state file (<stateRoot>/land-graph/ssh-down.json · host → until) shared by every reader in every tick: a connect
 *    failure (exit 255 · spawn timeout) marks the host down for land-checks-remote.yaml ssh_down_remember_min · a remembered host
 *    answers at once (the same fail-closed answer the slow path gave) · past the window it is asked once more.
 * 세 얼굴: 관측 = ssh-down.json ⊕ the decision why «host-unavailable <h> (ssh connection failed …)» / 판단 근거 = the connect result of
 *   the last read / 수복과 인계 = the head re-gates on an available host (receipt-rehome) · a host that returns is asked after the window.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { withFileLockSync } from '../storage/file-lock.js';

export interface SshDownMemory {
  /** until when this host is remembered down (ISO) · null = not remembered (or the window passed). */
  downUntil(host: string): string | null;
  /** remember a connect failure now. */
  markDown(host: string): void;
}

export const sshDownPath = (stateRoot: string): string => join(stateRoot, 'land-graph', 'ssh-down.json');

const readMap = (file: string): Record<string, string> => {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, u]) => typeof u === 'string' && Number.isFinite(Date.parse(u as string)))) as Record<string, string>;
  } catch { return {}; }
};

/** A file-backed memory (the window in ms · the clock injected for tests). A torn / unreadable file reads as empty. */
export function fileSshDownMemory(stateRoot: string, rememberMs: number, now: () => number = Date.now): SshDownMemory {
  const file = sshDownPath(stateRoot);
  return {
    downUntil(host) {
      const until = readMap(file)[host.toLowerCase()];
      return until && Date.parse(until) > now() ? until : null;
    },
    markDown(host) {
      try {
        mkdirSync(dirname(file), { recursive: true });
        // r1: read-modify-rename under one cross-process lock — two ticks failing on different hosts at once both keep their row
        withFileLockSync(`${file}.lock`, () => {
          const t = now();
          // keep only live entries · the newest failure wins
          const map = Object.fromEntries(Object.entries(readMap(file)).filter(([, u]) => Date.parse(u) > t));
          map[host.toLowerCase()] = new Date(t + rememberMs).toISOString();
          const tmp = `${file}.${process.pid}.tmp`;
          writeFileSync(tmp, JSON.stringify(map));
          renameSync(tmp, file);
        }, { breakDeadHolder: true });
      } catch { /* lock busy / unwritable: the per-process memory still holds it */ }
    },
  };
}

/** graphs/policies/land-checks-remote.yaml ssh_down_remember_min (minutes) · null = absent / malformed (no cross-tick memory). */
export function sshDownRememberMin(path = join(resolve(import.meta.dir, '../..'), 'graphs', 'policies', 'land-checks-remote.yaml')): number | null {
  try {
    const v = (parse(readFileSync(path, 'utf8')) as { ssh_down_remember_min?: unknown } | null)?.ssh_down_remember_min;
    return typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null;
  } catch { return null; }
}
