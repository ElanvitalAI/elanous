import { execFile, spawnSync } from 'node:child_process';
import { lstatSync, realpathSync, statSync, readdirSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { debug } from '../debug/log.js';
import { homeTestInstanceRoot, prodInstanceRoot } from '../instance/resolve.js';
import { isProcessAlive } from '../pty-shell/pty-manifest.js';
import { requestEls } from './client.js';
import { holdersDir, loadHolderMeta } from './holder.js';
import { loadElsLifecyclePolicy } from './lifecycle-policy.js';
import { elsSocketPath, elsToolSocketPath } from './protocol.js';

export function orphanScope(root: string, production: string, worktree?: string, explicitTest = false): string | undefined {
  // Canonical paths protect production even if it is reached through a test-named symlink.
  try {
    const canonical = realpathSync(root);
    let canonicalProduction: string;
    try { canonicalProduction = realpathSync(production); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return;
      canonicalProduction = production;
    }
    if (root === production || canonical === canonicalProduction) return;
    if (explicitTest || basename(canonical) === basename(homeTestInstanceRoot())) return 'test-universe';
    if (worktree) {
      try { statSync(worktree); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'removed-worktree'; }
    }
  } catch { /* An unresolved root supplies no authority to stop a server. */ }
}

export function createOrphanIdleCheck(idleMs: number, now: () => number = performance.now.bind(performance)) {
  let activeAt = now();
  return {
    activity() { activeAt = now(); },
    eligible(scope: string | undefined, busy: () => boolean): boolean {
      if (!scope) return false;
      if (busy()) { activeAt = now(); return false; }
      return now() - activeAt > idleMs;
    },
  };
}

/** Detached holders can outlive the serve and its journal bindings. An unreadable record blocks cleanup. */
export function hasLiveServeChild(root: string, pid: number, timeout: number): boolean {
  try {
    const ps = spawnSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8', timeout });
    if (ps.status !== 0 || !ps.pid) return true;
    if (ps.stdout.trim().split('\n').some(line => {
      const [child, parent] = line.trim().split(/\s+/u).map(Number);
      return parent === pid && child !== ps.pid;
    })) return true;
    const dir = holdersDir(root);
    let names: string[];
    try { names = readdirSync(dir); }
    catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
    return names.filter(name => name.endsWith('.json')).some(name => {
      const meta = loadHolderMeta(join(dir, name));
      return !meta || meta.pid <= 0 || isProcessAlive(meta.pid);
    });
  } catch { return true; }
}

export function parseElsListeners(output: string): { pid: number; root: string }[] {
  const listeners = new Map<string, { pid: number; root: string }>();
  let pid = 0;
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    if (!Number.isSafeInteger(pid) || pid <= 0 || !line.startsWith('n')) continue;
    const path = line.slice(1);
    if (!isAbsolute(path)) continue;
    const root = dirname(dirname(path));
    if (path === elsSocketPath(root)) listeners.set(path, { pid, root });
  }
  return [...listeners.values()];
}

async function listElsListeners(timeout: number) {
  const uid = process.getuid?.();
  if (uid === undefined) return [];
  return new Promise<ReturnType<typeof parseElsListeners>>((resolve, reject) => {
    execFile('lsof', ['-nP', '-a', '-u', String(uid), '-U', '-Fpn'], { timeout }, (error, stdout, stderr) => {
      if (error && !(error.code === 1 && !stdout && !stderr)) reject(error);
      else resolve(parseElsListeners(stdout));
    });
  });
}

export type ElsSweepEntrance = 'els-refresh' | 'guardian-tick';

export async function sweepElsOrphans(ledgerRoot: string, entrance: ElsSweepEntrance): Promise<void> {
  const policy = loadElsLifecyclePolicy();
  const production = prodInstanceRoot();
  for (const { pid, root } of await listElsListeners(policy.timeoutMs)) {
    if (root === production || (ledgerRoot !== production && root !== ledgerRoot)) continue;
    const socket = elsToolSocketPath(root);
    try {
      if (realpathSync(root) === realpathSync(production)) continue;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') continue; }
    try {
      const stat = lstatSync(socket);
      if (!stat.isSocket() || stat.uid !== process.getuid?.()) continue;
    } catch { continue; }
    const reply = await requestEls(socket, { op: 'lifecycle', action: 'reap', pid }, policy.timeoutMs, null);
    if (reply.exitCode !== 0 || !['test-universe', 'removed-worktree'].includes(reply.message)) continue;
    const deadline = performance.now() + policy.timeoutMs;
    while (isProcessAlive(pid) && performance.now() < deadline) await Bun.sleep(policy.retryMs);
    const stopped = !isProcessAlive(pid);
    const { recordRunExit } = await import('../harness/harness-incidents.js');
    recordRunExit({
      runId: `els-orphan-${pid}-${randomUUID()}`, pid, at: new Date().toISOString(), entrance,
      reason: `els-orphan:${reply.message}`, signal: 'SIGTERM', status: null,
      lastLines: [root, stopped ? 'Server exited' : 'Server still present after SIGTERM'],
    }, ledgerRoot);
    debug.log('els', 'orphan-serve-reap', { pid, root, scope: reply.message, entrance, stopped });
  }
}

export async function refreshElsClients(socket: string, sha: string): Promise<boolean> {
  if (!sha) return false;
  const policy = loadElsLifecyclePolicy();
  const deadline = performance.now() + policy.timeoutMs;
  do {
    const remaining = Math.max(1, deadline - performance.now());
    const reply = await requestEls(socket, { op: 'lifecycle', action: 'refresh', sha }, remaining, null);
    if (reply.exitCode === 0) return true;
    if (performance.now() < deadline) await Bun.sleep(policy.retryMs);
  } while (performance.now() < deadline);
  return false;
}
