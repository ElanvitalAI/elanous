// LIST-TABS-REST-UNSEEN — the two list tabs the installer opens («↻ loops (N)» · «⏱ triggers (M)»).
//
// S: each of them read the registry and drew itself again at every change, for whoever might look. C: nobody looked: two of them, on a version of a week
//    ago, had used 22 hours of CPU by 12-29. A: a list reads and draws while somebody looks, and at once when somebody comes; and the installer's pass
//    opens its own list anew when that one runs an older version and no person ever looked or typed there as far as can be told.
import { spawnSync } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import type { BoardVisibility } from '../tui/board-terminal.js';

export type ListPane = { readonly tab?: string; readonly state?: string; readonly reach?: string; readonly cwd?: string; readonly pid?: number;
  readonly command?: readonly string[]; readonly viewerCount?: number; readonly personKeyAt?: number };

/** Draws for a person who looks: at once when one comes, then every `everyMs` when `changed`. Unseen it reads nothing. No `visibility` = always looked at. */
export async function drawWhileSeen(o: { readonly visibility?: BoardVisibility; readonly changed: () => boolean; readonly draw: () => Promise<void>; readonly everyMs?: number; readonly ended?: () => boolean }): Promise<void> {
  let seen = !o.visibility, came = seen, wake = () => {};
  const stop = o.visibility?.subscribe(now => { if (now && !seen) came = true; seen = now; if (now) wake(); });
  try {
    while (!o.ended?.()) {
      if (!seen) { await new Promise<void>(done => { wake = done; if (seen) done(); }); continue; }
      if (came || o.changed()) { came = false; await o.draw(); }
      await new Promise<void>(done => {
        const t = setTimeout(done, o.everyMs ?? 2_000);   // not-policy: the pace of a screen somebody looks at, as before
        wake = () => { if (came) { clearTimeout(t); done(); } };
      });
    }
  } finally { stop?.(); }
}

/** Was this program's terminal ever read after it started, i.e. did a key or a click reach it? What cannot be told counts as yes. */
export function terminalUsed(pid: number): boolean {
  const ps = spawnSync('ps', ['-o', 'lstart=,tty=', '-p', String(pid)], { encoding: 'utf8', timeout: 10_000, env: { ...process.env, LC_ALL: 'C' } });
  const row = /^\s*(.*\S)\s+(\S+)\s*$/u.exec(ps.stdout ?? ''), started = Date.parse(row?.[1] ?? '');
  if (ps.status !== 0 || !row || !Number.isFinite(started)) return true;
  try { return statSync(`/dev/${row[2]}`).atimeMs >= started + 2_000; } catch { return true; }   // not-policy: ps gives whole seconds
}

/** The list tabs of this installer that run another version than `root`, with nobody attached and no key ever pressed. */
export function untouchedOldLists(panes: readonly ListPane[], root: string, used: (pid: number) => boolean = terminalUsed): Set<string> {
  const real = (path: string): string => { try { return realpathSync(path); } catch { return path; } };
  const here = real(root), old = new Set<string>();
  for (const p of panes) {
    const at = p.command?.findIndex((word, k) => word === 'loop' && p.command![k + 1] === 'trigger' && /^(?:loops|triggers)$/u.test(p.command![k + 2] ?? '')) ?? -1;
    if (at < 1 || !/\/bin\/elanous\.mjs$/u.test(p.command![at - 1]!) || !p.tab || p.state === 'exited' || (p.reach ?? 'local') !== 'local') continue;
    // the pass starts a list in the folder of its version, and an installed version has a folder of its own
    if (!p.cwd || !/\/versions\/[^/]+\//u.test(p.cwd) || real(p.cwd) === here) continue;
    if (p.viewerCount !== 0 || p.personKeyAt !== undefined || !p.pid || used(p.pid)) continue;
    old.add(p.tab);
  }
  return old;
}
