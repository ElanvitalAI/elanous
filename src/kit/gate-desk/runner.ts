import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { elanousInvocation, spawnElanous, type SpawnElanousOptions } from '../../instance/spawn-elanous.js';
import { cancel, type DeskStore, type JobCancellation } from './index.js';

export function processIdentity(pid: number): string | null {
  try { return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1)!.split(' ')[19]!; }
  catch { return null; }
}
/** When this process started. /proc is exact; elsewhere ps gives the second, in one fixed language and time zone. */
export function processBorn(pid: number): string | null {
  if (process.platform === 'linux') return processIdentity(pid);
  const r = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 2_000, env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } }); // Source: harness-cli-command.ts readStartTime
  return r.status === 0 ? r.stdout.trim() || null : null;
}
export function spawnDeskRunner(args: readonly string[], opts: SpawnElanousOptions, graceSec: number) {
  if (process.platform !== 'linux') return spawnElanous(args, { ...opts, detached: true, stdio: 'ignore' });
  const invocation = elanousInvocation(args, opts);
  return spawn('python3', [join(import.meta.dir, 'runner.py'), String(graceSec), invocation.command, ...invocation.args],
    { detached: true, stdio: 'ignore', env: invocation.env });
}

/** Keep the slot occupied until the exact recorded group is gone; a failed stop is never a successful cancellation. */
export async function cancelDeskJob(store: DeskStore, key: string, actor: JobCancellation, timeoutMs: number) {
  // Linux owns the subreaper proof; other platforms retain their existing cancellation behavior.
  if (process.platform !== 'linux') return cancel(store, key, Date.now(), pid => process.kill(pid, 'SIGTERM'), actor,
    job => !job.runner || job.runner.host === hostname());
  const job = store.withLock(key, () => {
    const cur = store.read(key);
    if (cur?.status === 'running' && cur.runner?.pid) {
      if (cur.remoteRun || cur.runner.host !== hostname() || !cur.runner.pgid || cur.runner.pgid <= 1 || cur.runner.pgid === process.pid || !cur.runner.identity)
        throw new Error('Cancellation requires a local supervised group; legacy and remote runs need their owning supervisor');
      store.write({ ...cur, cancellation: actor, runner: { ...cur.runner, state: 'cancel-pending' } });
    }
    return cur;
  });
  if (job?.status === 'running' && job.runner?.pid) {
    const { pgid, identity } = job.runner;
    if (processIdentity(pgid!) === identity) {
      try { process.kill(-pgid!, 'SIGTERM'); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e; }
      store.event({ ev: 'cancel-signal', key, attempt: job.attempt, pgid, signal: 'SIGTERM', ...actor });
      const until = Date.now() + timeoutMs;
      while (true) {
        try { process.kill(-pgid!, 0); }
        catch (e) { if ((e as NodeJS.ErrnoException).code === 'ESRCH') break; throw e; }
        if (Date.now() >= until) throw new Error(`Runner group ${pgid} did not stop; cancellation remains pending`);
        await Bun.sleep(20); // not-policy: polling cadence, not the termination budget
      }
    } else {
      if (processIdentity(pgid!) !== null) throw new Error('Runner identity changed; refusing reused process group');
      try { process.kill(-pgid!, 0); throw new Error('Leader missing but group survives; stop requires operator inspection'); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e; }
    }
    store.event({ ev: 'cancel-reaped', key, attempt: job.attempt, pgid, ...actor });
  }
  return cancel(store, key, Date.now(), undefined, actor, cur => !job || cur.attempt === job.attempt);
}
