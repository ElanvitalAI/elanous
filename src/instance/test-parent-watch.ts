import { readFileSync } from 'node:fs';
import { extractConfigDirFlag } from '../cli/config-dir-flag.js';
import { extractTestFlag, resolveTestRoot } from '../cli/test-flag.js';
import { extractTestStateDirFlag } from '../cli/test-state-dir-flag.js';
import { flushDiagnostics, logDiagnostic } from '../mss/logging/diagnostic-sink.js';
import { isPidAlive } from '../process/pid-liveness.js';
import { resolveInstance } from './resolve.js';
import { testProcessSignal } from './test-process-signal.js';

export const DEFAULT_PARENT_WATCH_POLL_MS = 2_000; // not-policy: internal liveness poll cadence well under the 60s parent-exit contract.

export interface TestParentWatchDeps {
  argv?: readonly string[];
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  pid?: number;
  ppid?: () => number;
  isAlive?: (pid: number) => boolean;
  isSessionLeader?: (pid: number) => boolean;
  pollMs?: number;
  writeStderr?: (text: string) => void;
  recordDiagnostic?: (data: Record<string, unknown>) => void;
  onParentExit?: (reason: string) => void;
  exit?: (code: number) => void;
}

export interface TestParentWatchHandle {
  active: boolean;
  stop: () => void;
  checkNow: () => boolean;
}

/** True when this process started its own POSIX session (setsid / spawn detached:true). */
export function isPosixSessionLeader(pid: number = process.pid): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (process.platform === 'linux') {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const rparen = stat.lastIndexOf(')');
      if (rparen === -1) return false;
      const fields = stat.slice(rparen + 2).trim().split(/\s+/);
      // /proc/<pid>/stat after ')': state(0), ppid(1), pgrp(2), session(3)
      return Number(fields[3]) === pid;
    } catch {
      return false;
    }
  }
  if (process.platform === 'darwin') {
    try {
      const spawnSync = (globalThis as { Bun?: { spawnSync?: (cmd: string[]) => { exitCode: number; stdout: { toString(): string } } } }).Bun?.spawnSync;
      if (!spawnSync) return false;
      const res = spawnSync(['ps', '-o', 'sid=', '-p', String(pid)]);
      return res.exitCode === 0 && Number(res.stdout.toString().trim()) === pid;
    } catch {
      return false;
    }
  }
  return false;
}

/** True when the process was intentionally detached to outlive its parent. */
export function isIntentionallyDetached(
  env: NodeJS.ProcessEnv = process.env,
  pid: number = process.pid,
  sessionLeaderFn: (pid: number) => boolean = isPosixSessionLeader,
): boolean {
  if (env.ELANOUS_NEXUS_BG_PARENT === '1') return true;
  if (env.ELANOUS_DETACHED === '1') return true;
  if (env.ELANOUS_KEEP_ALIVE_ON_PARENT_EXIT === '1') return true;
  return sessionLeaderFn(pid);
}

/** True only when a test launched this eln command in a test directory and did not detach it. */
export function shouldWatchTestParent(opts: {
  argv?: readonly string[];
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  pid?: number;
  isSessionLeader?: (pid: number) => boolean;
} = {}): boolean {
  const argv = opts.argv ?? process.argv;
  const env = opts.env ?? process.env;
  const cwd = opts.cwd ?? process.cwd();
  const pid = opts.pid ?? process.pid;

  if (isIntentionallyDetached(env, pid, opts.isSessionLeader)) return false;

  const testFlag = extractTestFlag(argv);
  const testStateDir = extractTestStateDirFlag(argv).dir;
  const hasTestSignal = testProcessSignal(env) !== null
    || env.ELANOUS_STATE_DIR_SOURCE === 'test'
    || testFlag.globalFound
    || testStateDir !== undefined;
  if (!hasTestSignal) return false;

  const configDir = extractConfigDirFlag(argv).dir;
  const testRoot = testFlag.globalFound ? (resolveTestRoot(cwd, testFlag.globalExplicitDir) ?? undefined) : undefined;
  const explicitDir = configDir ?? testStateDir ?? testRoot;
  const instance = resolveInstance({
    explicitFlagRoot: explicitDir,
    stampedStateDir: env.ELANOUS_STATE_DIR,
    installedCopy: false,
  }, env);

  return instance.kind === 'test';
}

function resolvePollMs(env: NodeJS.ProcessEnv, override?: number): number {
  if (override !== undefined && Number.isFinite(override) && override > 0) return override;
  const raw = env.ELANOUS_TEST_PARENT_POLL_MS?.trim();
  if (raw) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 50 && parsed <= 30_000) return parsed;
  }
  return DEFAULT_PARENT_WATCH_POLL_MS;
}

/** Monitor the parent test process and exit with a logged reason if it disappears. */
export function installTestParentWatch(deps: TestParentWatchDeps = {}): TestParentWatchHandle {
  const argv = deps.argv ?? process.argv;
  const env = deps.env ?? process.env;
  const cwd = deps.cwd ?? process.cwd();
  const pid = deps.pid ?? process.pid;

  if (!shouldWatchTestParent({ argv, env, cwd, pid, isSessionLeader: deps.isSessionLeader })) {
    return { active: false, stop: () => {}, checkNow: () => false };
  }

  const ppidFn = deps.ppid ?? (() => process.ppid);
  const isAlive = deps.isAlive ?? isPidAlive;
  const writeStderr = deps.writeStderr ?? ((text: string) => { process.stderr.write(text); });
  const recordDiagnostic = deps.recordDiagnostic ?? ((data: Record<string, unknown>) => {
    try {
      logDiagnostic('instance.parent-watch', 'parent-exited', data, { level: 'warn' });
      flushDiagnostics();
    } catch { /* logging failure must never block exit */ }
  });
  const exit = deps.exit ?? ((code: number) => { process.exit(code); });

  const initialParentPid = ppidFn();
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };

  const checkNow = (): boolean => {
    if (stopped) return false;
    const currentPpid = ppidFn();
    const reparented = currentPpid !== initialParentPid;
    const parentDead = !isAlive(initialParentPid);
    if (!reparented && !parentDead) return false;

    stop();
    const reason = `[test-parent-watch] exiting: parent test process ${initialParentPid} disappeared (current ppid=${currentPpid})`;
    try { writeStderr(`${reason}\n`); } catch { /* ignore stderr failure */ }
    recordDiagnostic({ initialParentPid, currentPpid, pid, reason });
    if (deps.onParentExit) {
      deps.onParentExit(reason);
    } else {
      exit(1);
    }
    return true;
  };

  const pollMs = resolvePollMs(env, deps.pollMs);
  timer = setInterval(checkNow, pollMs);
  timer.unref?.();

  return { active: true, stop, checkNow };
}
