// WIN-FIRSTRUN-BUN-ADD-HANG — the guard around one Windows first-run install attempt: the deadline, ending the installer's
// whole process tree, and the verdict the person reads (Retry or «restart Windows»).
// S: 12-18 Azure D2s · fresh Windows 11: the app's 15 min timeout ended PowerShell only; its bun.exe kept fetching for 20 min+.
//    A Retry beside a live orphan races it, and a `close` that never comes (an orphan holding the pipes) would hang the step.
// C: on Windows only `taskkill /PID <pid> /T /F` exiting 0 proves the tree ended. Anything else = «not ended».
// Q: when does an attempt end, and what does it say?
// A: armInstallDeadline() — at the timeout end the tree; past `killCapMs` for taskkill, or `2 × killCapMs` with no exit, the
//    attempt is over whatever `close` does. attemptVerdict() — tree not ended → restartPending (the step waits for a Windows
//    restart: no Retry, no automatic retry) · timed out → the hosts to allow and the repair kit · other exit → the log + the kit.
//    Caller: first-run-win-native.ts install(). FirstRunSetup.kit() re-throws RestartPending so the step reaches «waiting».
import { repairPolicy } from './doctor-remedy.js';

/** The slice of a child process the guard needs (node:child_process ChildProcess fits). */
export interface GuardedChild { pid?: number; kill: () => boolean }
type Emitter = { once: (event: string, listener: (...args: never[]) => void) => unknown };
export type GuardSpawn = (cmd: string, args: string[], opts: { windowsHide: boolean; stdio: 'ignore' }) => Emitter;

/** How the tree ended (or not): the caller reports `false` — it never waits on a `close` that may not come. */
export type KillOutcome = { ended: 'tree' | 'child' } | { ended: false; why: string };

/** End the installer and everything it started (bun.exe): `taskkill /T` on Windows, the child alone elsewhere. */
export function killInstallTree(child: GuardedChild, spawnImpl: GuardSpawn, platform: NodeJS.Platform = process.platform, capMs = 10_000,
  report: (outcome: KillOutcome) => void = () => undefined): void {
  const childAlone = (why?: string) => {
    let ok = false;
    try { ok = child.kill(); } catch { ok = false; }
    report(ok ? { ended: 'child' } : { ended: false, why: why ?? 'the installer could not be ended' });
  };
  if (platform === 'win32' && child.pid) {
    try {
      const killer = spawnImpl('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      // Only taskkill /T exiting 0 proves the TREE ended. Failing, erroring or hanging = «tree not ended» whatever
      // child.kill() says (the parent may close while bun.exe lives on) — best-effort kill, then report the failure.
      let settled = false;
      const fallback = (why: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(cap);
        try { child.kill(); } catch { /* best effort */ }
        report({ ended: false, why: `taskkill ${why}` });
      };
      const cap = setTimeout(() => fallback(`did not finish in ${capMs} ms`), capMs);
      cap.unref?.();
      killer.once('error', () => fallback('could not start'));
      killer.once('exit', ((code: number | null) => {
        if (code === 0) { settled = true; clearTimeout(cap); report({ ended: 'tree' }); } else fallback(`exited ${code ?? 'without a code'}`);
      }) as never);
      return;
    } catch { /* taskkill could not be spawned: fall through to the child alone */ }
  }
  childAlone();
}

export interface DeadlineOptions {
  child: GuardedChild;
  spawnImpl: GuardSpawn;
  platform?: NodeJS.Platform;
  /** The installer's own time (policy install_timeout_ms). */
  timeoutMs: number;
  /** How long ending the tree may take (policy kill_cap_ms); with no exit after 2 × this, the attempt is over. */
  killCapMs: number;
  /** The timeout passed: the attempt is now «timed out». */
  onTimedOut: () => void;
  /** The tree was not proven ended, or nothing exited in time: end the attempt now with this reason. */
  onKillFailed: (why: string) => void;
}

/** Arm the attempt's deadline. `disarm()` when the attempt ended on its own (close / error). */
export function armInstallDeadline(o: DeadlineOptions): { disarm: () => void } {
  let hard: ReturnType<typeof setTimeout> | undefined;
  let over = false;
  const fail = (why: string) => { if (over) return; over = true; if (hard) clearTimeout(hard); o.onKillFailed(why); };
  const timer = setTimeout(() => {
    o.onTimedOut();
    killInstallTree(o.child, o.spawnImpl, o.platform ?? process.platform, o.killCapMs, (outcome) => {
      if (outcome.ended === false) fail(outcome.why);
      else if (outcome.ended === 'child') fail('only the installer itself could be ended');
    });
    hard = setTimeout(() => fail(`no exit within ${o.killCapMs * 2} ms after the stop`), o.killCapMs * 2);
  }, o.timeoutMs);
  return { disarm: () => { over = true; clearTimeout(timer); if (hard) clearTimeout(hard); } };
}

/** The installer's tree could not be ended: the line names it, and the one thing the person can do. */
export function installKillFailedDetail(why: string): string {
  return `Installing Elanous on Windows ran out of time and could not be stopped completely (${why}). Restart Windows, then open Elanous — setup starts again by itself.`;
}

/** The installer ran out of time (its tree was ended): what was slow, what to check, the repair kit. */
export function installTimeoutDetail(timeoutMs: number, remedyMiss?: string): string {
  const min = Math.max(1, Math.round(timeoutMs / 60_000));
  const p = repairPolicy();
  const hosts = ['registry.npmjs.org', ...p.mirrors.map((m) => new URL(m.base).host)].join(', ');
  return `Installing Elanous on Windows did not finish in ${min} min — downloading its components is slow or blocked. `
    + `Import a repair kit file (${p.kit.extension}), or check the internet connection / ask IT to allow ${hosts}, then press Retry.`
    + (remedyMiss ? ` ${remedyMiss}` : '');
}

export interface AttemptResult { code: number | null; timedOut: boolean; killFailed?: string }

/** A failed attempt → what the step shows; null = the installer exited 0 (the caller checks what it left). */
export function attemptVerdict(r: AttemptResult, timeoutMs: number, remedyMiss?: string): { ok: false; restartPending: boolean; detail: string } | null {
  // a tree that may still run: no Retry beside a live orphan — the step waits for a Windows restart
  if (r.killFailed) return { ok: false, restartPending: true, detail: installKillFailedDetail(r.killFailed) };
  if (r.timedOut) return { ok: false, restartPending: false, detail: installTimeoutDetail(timeoutMs, remedyMiss) };
  // any other failed exit after a part miss names the hosts and the kit (the card's «Repair from a file»)
  if (r.code !== 0) {
    return { ok: false, restartPending: false,
      detail: `Installing Elanous on Windows stopped (exit ${r.code ?? 'timeout'}). See the log for its last lines.${remedyMiss ? ` ${remedyMiss}` : ''}` };
  }
  return null;
}
