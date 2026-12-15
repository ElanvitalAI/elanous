import { spawn, type ChildProcess } from 'node:child_process';

/** One SSH invocation, optionally streaming a launcher script and stop signal on stdin. */
export type SshRun = (
  host: string,
  command: string,
  stdin: string | null,
  opts: { readonly timeoutMs: number; readonly signal?: AbortSignal; readonly controlStdin?: boolean },
) => Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }>;

/** Collect one child's output. Past `capBytes` on either stream the child is stopped and the run REJECTS — a truncated
 *  output is never returned as the child's answer (the old execFile maxBuffer failed the same way).
 *  `onStdout` takes the raw stdout bytes instead (the result's stdout is then '') and owns its own bound: a throw stops the
 *  child and the run rejects with that error. */
export function collectChild(child: ChildProcess, stdin: string | null, opts: { readonly timeoutMs: number; readonly capBytes: number; readonly stop?: AbortSignal; readonly controlStdin?: boolean; readonly keepStdin?: boolean; readonly onStdout?: (chunk: Buffer) => void }):
  Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolve, reject) => {
    let out = '', err = '', overflow: string | null = null;
    let sinkFailure: Error | null = null;
    const take = (which: 'stdout' | 'stderr', b: Buffer): void => {
      if (overflow || sinkFailure) return;
      if (which === 'stdout' && opts.onStdout) {
        try { opts.onStdout(b); } catch (error) { sinkFailure = error instanceof Error ? error : new Error(String(error)); child.kill('SIGTERM'); }
        return;
      }
      if (which === 'stdout') out += b.toString('utf8'); else err += b.toString('utf8');
      if ((which === 'stdout' ? out : err).length > opts.capBytes) { overflow = which; child.kill('SIGTERM'); }
    };
    child.stdout?.on('data', (b: Buffer) => take('stdout', b));
    child.stderr?.on('data', (b: Buffer) => take('stderr', b));
    const stop = (): void => {
      child.stdin?.end(JSON.stringify(typeof opts.stop?.reason === 'string' ? opts.stop.reason : 'batch stopped') + '\n');
    };
    const timer = setTimeout(() => child.kill('SIGTERM'), opts.timeoutMs);
    const cleanup = (): void => {
      clearTimeout(timer);
      opts.stop?.removeEventListener('abort', stop);
    };
    child.on('error', (e) => { cleanup(); reject(e); });
    child.on('close', (code) => {
      cleanup();
      if (sinkFailure) reject(sinkFailure);
      else if (overflow) reject(new Error(`child ${overflow} exceeded ${opts.capBytes} bytes — output truncated, run failed`));
      else resolve({ code, stdout: out, stderr: err });
    });
    const streamError = (stream: string, error: Error): void => {
      cleanup();
      child.kill('SIGTERM');
      reject(new Error(`child ${stream} error: ${error.message}`));
    };
    child.stdin?.on('error', (error: Error) => streamError('stdin', error));
    child.stdout?.on('error', (error: Error) => streamError('stdout', error));
    child.stderr?.on('error', (error: Error) => streamError('stderr', error));
    if (opts.controlStdin) {
      if (stdin !== null) child.stdin?.write(stdin + '\0');
      opts.stop?.addEventListener('abort', stop, { once: true });
      if (opts.stop?.aborted) stop();
    } else if (!opts.keepStdin) child.stdin?.end(stdin ?? '');
  });
}

export const liveSsh: SshRun = (host, command, stdin, opts) => collectChild(
  spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, command], { stdio: ['pipe', 'pipe', 'pipe'], ...(opts.signal && !opts.controlStdin ? { signal: opts.signal } : {}) }),
  stdin, { timeoutMs: opts.timeoutMs, capBytes: 16 * 1024 * 1024, controlStdin: opts.controlStdin, stop: opts.controlStdin ? opts.signal : undefined });
