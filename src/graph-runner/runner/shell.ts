import { killTree, needsShellMessage, runnerShell, spawnScript, treeOptions, type ProcessTreeDeps } from '../../platform/process-tree.js';
import type { WorkflowDeps } from '../../workflow-runtime/types.js';

/** Grace between SIGTERM and SIGKILL when a cmd node's process group is stopped (timeout · abort). */
export const NODE_KILL_GRACE_MS = 5_000; // not-policy: SIGTERM→SIGKILL signal-protocol grace for an exiting process group, not a tunable knob

/** Signal a cmd node's whole process group — the `/bin/bash -c` wrapper AND every command it forked. Killing only the
 *  wrapper (execFile `timeout`) orphaned the real command: `bash -c 'bun … tick && echo ok || echo fail'` forks bun, so a
 *  timed-out node left bun running under launchd. 11-30 20:3x: 93 orphaned train-manager ticks + land-steward ticks kept
 *  walking worktrees with git, load 300, every loop tick then timed out too (LOOP-TICK-ORPHANS). */
export function killNodeGroup(pid: number | undefined, signal: NodeJS.Signals, fallback?: () => void, deps: ProcessTreeDeps = {}): void {
  try { killTree(pid, signal, { ...deps, fallback }); } catch { /* already gone */ }
}

const NODE_OUTPUT_MAX_BYTES = 10 * 1024 * 1024; // not-policy: the execFile maxBuffer this runner already used inline (10 MiB), kept per stream

export function realRunBash(onSpawn: (pid: number) => boolean, graceMs = NODE_KILL_GRACE_MS, deps: ProcessTreeDeps = {}): WorkflowDeps['runBash'] {
  return (body, opts) => new Promise((resolve, reject) => {
    let unverified: ReturnType<typeof setTimeout> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let hardKill: ReturnType<typeof setTimeout> | undefined;
    let failure: Error | undefined;
    let settled = false;
    // spawn (not execFile): Bun's execFile ignores `detached` (measured on msb1 11-30 — the child shared the runner's
    // group and kill(-pid) hit ESRCH). detached = the node leads its own process group, so a stop reaches the forked command.
    const shell = runnerShell('bash', deps);
    if (!shell.found) throw new Error(`${shell.reason}: ${needsShellMessage()}`);
    const child = spawnScript(shell, body, { cwd: opts.cwd, env: opts.env, stdio: ['ignore', 'pipe', 'pipe'] }, deps);
    let stopping = false;
    const out: Buffer[] = []; const err: Buffer[] = [];
    const stopGroup = (why?: Error): void => {
      if (why && !failure) failure = why;
      if (stopping) return;
      stopping = true;
      killNodeGroup(child.pid, 'SIGTERM', () => child.kill('SIGTERM'), deps);
      if (treeOptions(deps).detached) {
        // stays armed after bash exits: a child blocked in a sync call ignores SIGTERM.
        hardKill = setTimeout(() => killNodeGroup(child.pid, 'SIGKILL', undefined, deps), graceMs);
        hardKill.unref?.();
      }
    };
    const onAbort = (): void => stopGroup(Object.assign(new Error('The operation was aborted'), { name: 'AbortError', code: 'ABORT_ERR' }));
    // per stream, like execFile's maxBuffer (Terra #41019 r1 MF1): stdout and stderr each get the full budget.
    const collect = (sink: Buffer[]) => { let bytes = 0; return (chunk: Buffer): void => {
      bytes += chunk.length;
      if (bytes > NODE_OUTPUT_MAX_BYTES) { stopGroup(Object.assign(new Error('stdout/stderr maxBuffer length exceeded'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' })); return; }
      sink.push(chunk);
    }; };
    child.stdout?.on('data', collect(out));
    child.stderr?.on('data', collect(err));
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      if (unverified) clearTimeout(unverified);
      if (deadline) clearTimeout(deadline);
      opts.signal?.removeEventListener('abort', onAbort);
      fn();
    };
    child.on('error', (error) => finish(() => reject(error)));
    child.on('close', (code, signal) => finish(() => {
      const stdout = Buffer.concat(out).toString('utf8'); const stderr = Buffer.concat(err).toString('utf8');
      if (failure) { reject(Object.assign(failure, { stdout, stderr })); return; }
      if (code === null) { reject(Object.assign(new Error(`Command failed: killed by ${signal ?? 'signal'}`), { killed: true, signal, code: null, stdout, stderr })); return; }
      resolve({ stdout, stderr, exitCode: code });
    }));
    if (opts.timeoutMs && opts.timeoutMs > 0) {
      // wait-reason: the command has the time its node allows; past it the whole process group is stopped
      deadline = setTimeout(() => stopGroup(Object.assign(new Error(`Command failed: timed out after ${opts.timeoutMs} ms`), { killed: true, signal: 'SIGTERM', code: null })), opts.timeoutMs);
    }
    if (opts.signal) {
      if (opts.signal.aborted) onAbort();
      else opts.signal.addEventListener('abort', onAbort, { once: true });
    }
    if (child.pid) {
      try {
        if (!onSpawn(child.pid)) {
          // A process can exit before ps observes it. A completed child is safe to report;
          // an unverified child still running must not be left without a tracked PID.
          unverified = setTimeout(() => {
            if (child.exitCode !== null || child.signalCode !== null) return;
            stopGroup(new Error(`cannot verify node process start: ${child.pid}`));
          }, 500);
        }
      } catch (error) { stopGroup(error as Error); }
    }
  });
}
