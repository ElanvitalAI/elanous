// ELS-TEST-HOLDER-CLEANUP — a pane holder outlives the els server on purpose, so a test that starts a server as a child process
// leaves the holders of that server behind: the test never learns their PIDs, and a run killed at its time limit cleans nothing.
// The test preload (test/github-block.ts) gives every child the PID of its test process; the els server passes it on, and a holder or
// server that carries it ends itself when that test process is gone. Nobody searches the process list, so no other run is touched.
import { normRoot, prodInstanceRoot } from '../instance/resolve.js';
import { loadElsLifecyclePolicy } from './lifecycle-policy.js';

/** Set only by the test preload. Without it nothing here runs. */
export const ELS_TEST_OWNER_ENV = 'ELS_TEST_OWNER_PID';

const gone = (pid: number): boolean => {
  try { process.kill(pid, 0); return false; } catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
};

/** Call `stop` once the test process that owns this one is gone. An els of the operating universe is never tied to a test. */
export function endWithTestOwner(stateRoot: string, stop: () => void): boolean {
  const pid = Number(process.env[ELS_TEST_OWNER_ENV]);
  if (!Number.isSafeInteger(pid) || pid <= 1 || normRoot(stateRoot) === prodInstanceRoot()) return false;
  const timer = setInterval(() => { if (gone(pid)) { clearInterval(timer); stop(); } }, loadElsLifecyclePolicy().testOwnerPollMs);
  timer.unref();
  return true;
}
