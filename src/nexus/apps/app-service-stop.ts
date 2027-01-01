import type { ChildProcess } from 'node:child_process';

const stopping = new WeakMap<ChildProcess, Promise<void>>();

/** Stop once, and do not report completion until the child has actually closed. */
export function stopAppProcess(child: ChildProcess): Promise<void> {
  const pending = stopping.get(child);
  if (pending) return pending;
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  const work = new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    const done = () => { clearTimeout(timer); child.removeListener('error', failed); resolve(); };
    const failed = (error: Error) => { clearTimeout(timer); child.removeListener('close', done); reject(error); };
    child.once('close', done);
    child.once('error', failed);
    // wait-reason: allow the app to flush data before escalation.
    timer = setTimeout(() => {
      try {
        if (child.exitCode === null && child.signalCode === null && !child.kill('SIGKILL')) {
          failed(new Error('app service stop failed'));
          return;
        }
        // wait-reason: a missing close notification is a failure, not a successful stop.
        timer = setTimeout(() => failed(new Error('app service stop timed out')), 1_000);
      } catch (error) { failed(error instanceof Error ? error : new Error('app service stop failed')); }
    }, 1_000);
    try {
      if (!child.kill('SIGTERM') && child.exitCode === null && child.signalCode === null) {
        failed(new Error('app service stop failed'));
      }
    } catch (error) { failed(error instanceof Error ? error : new Error('app service stop failed')); }
  });
  stopping.set(child, work);
  void work.finally(() => stopping.delete(child)).catch(() => {});
  return work;
}
