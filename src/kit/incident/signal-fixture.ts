import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadIncidentPolicy } from './index.js';

/** Pause only at the filesystem boundary inside a real incident commit. */
export async function signalHeldIncident(root: string, signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM', whileHeld?: () => void) {
  const policy = loadIncidentPolicy().policy!;
  const lock = join(root, 'incidents', 'incident.lock');
  const ready = join(root, 'commit-paused');
  const child = Bun.spawn([process.execPath, '-e', `
    import fs from 'node:fs';
    import { loadIncidentPolicy, raise } from ${JSON.stringify(new URL('./index.ts', import.meta.url).pathname)};
    import { casePath } from ${JSON.stringify(new URL('../case-ledger/index.ts', import.meta.url).pathname)};
    const [stateRoot, lock, ready] = process.argv.slice(1);
    const policy = loadIncidentPolicy().policy;
    const path = casePath(stateRoot, policy.domain);
    const stat = fs.statSync;
    const pause = new Int32Array(new SharedArrayBuffer(4));
    fs.statSync = (file, ...opts) => {
      if (file === path && fs.existsSync(lock) && fs.readFileSync(lock, 'utf8') === String(process.pid)) {
        fs.writeFileSync(ready, '');
        while (true) Atomics.wait(pause, 0, 0);
      }
      return stat(file, ...opts);
    };
    raise({ stateRoot, policy }, { key: 'signal', by: 'DSP', detail: 'fixture' }, new Date());
    throw new Error('commit returned without being interrupted');
  `, root, lock, ready], { env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: root }, stdout: 'ignore', stderr: 'inherit' });
  try {
    const until = performance.now() + policy.lockWaitMs;
    while (!existsSync(ready) && child.exitCode === null && performance.now() < until) await Bun.sleep(policy.lockPollMs!);
    const held = existsSync(ready) && readFileSync(lock, 'utf8') === String(child.pid);
    if (!held) throw new Error('child did not reach the incident commit while owning the lock');
    whileHeld?.();
    if (readFileSync(lock, 'utf8') !== String(child.pid)) throw new Error('child lost the incident lock before signaling');
    child.kill(signal);
    // The synchronous block never resumes. Like the CLI watchdog, the parent
    // escalates if the child's event loop cannot dispatch the TERM handler.
    const timer = setTimeout(() => child.kill('SIGKILL'), policy.lockWaitMs);
    const exit = await child.exited.finally(() => clearTimeout(timer));
    return { held, exit, lockAbsent: !existsSync(lock) };
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await child.exited;
  }
}
