// OWN-BUN-RUNTIME-UNIX — a released copy on Mac, Linux and WSL runs on its own Bun: <prefix>/runtime/bun/<version>/bun, named by
// versions/<copy>/bun (scripts/install.sh). Start-up definitions written by earlier releases still start the person's ~/.bun; the new
// copy moves over at its very first line, before anything listens: same process number, so a service is never up twice or left down.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readlinkSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import { isMainThread } from 'node:worker_threads';

interface InstalledCopy { prefix: string; folder: string }

/** The installed copy this entry file belongs to; undefined for a checkout or on Windows. */
export function installedCopy(binDir: string, platform: string = process.platform): InstalledCopy | undefined {
  const at = platform === 'win32' ? null : /^(.+)\/(?:current|versions\/[^/]+)(?=\/node_modules\/elanous\/bin\/?$)/.exec(binDir);
  return at ? { prefix: at[1]!, folder: at[0] } : undefined;
}

const real = (path: string): string | undefined => { try { return realpathSync(path); } catch { return undefined; } };
const isOwn = (prefix: string, bun: string | undefined): bun is string => !!bun && bun.startsWith(join(real(prefix) ?? prefix, 'runtime', 'bun') + sep);

/** The copy's own Bun when this process runs on another one. */
export function ownBunToMoveTo(copy: InstalledCopy, execPath: string = process.execPath): string | undefined {
  const own = real(join(copy.folder, 'bun'));
  return isOwn(copy.prefix, own) && own !== (real(execPath) ?? execPath) ? own : undefined;
}

type Execve = (file: string, args: string[], env: NodeJS.ProcessEnv) => void;

/** Replace this process by the same command on the copy's own Bun. Returns only when it stays on the Bun it has. */
export function moveToOwnBun(binDir: string, execve: Execve | undefined = process.execve as Execve | undefined): void {
  const copy = isMainThread ? installedCopy(binDir) : undefined;
  const own = copy && ownBunToMoveTo(copy);
  // A Bun that does not start here must not take a running service with it: the replaced process cannot come back.
  if (!own || !execve || spawnSync(own, ['--version'], { timeout: 20_000 }).status !== 0) return;
  try { execve(own, [own, ...process.execArgv, ...process.argv.slice(1)], process.env); }
  catch (error) { console.error(`[own-bun] kept ${process.execPath}: ${error instanceof Error ? error.message : error}`); }
}

/** The download failed when this copy was installed: the service tries once more at each start, beside its work. */
export function retryOwnBun(binDir: string, start: typeof spawn = spawn): boolean {
  const copy = installedCopy(binDir);
  let named: string | undefined;
  try { named = copy && readlinkSync(join(copy.folder, 'bun')); } catch { /* an earlier release or a server copy: nothing to retry */ }
  if (!copy || !named || isOwn(copy.prefix, real(named) ?? named) || named.startsWith(join(copy.prefix, 'runtime', 'bun') + sep)) return false;
  const child = start('bash', [join(binDir, '../scripts/install.sh'), '--own-bun-only', '--prefix', copy.prefix], { detached: true, stdio: 'ignore' });
  child.on?.('error', () => {});
  child.unref?.();
  return true;
}

/** What a start-up definition should name: <prefix>/bin/bun follows every update; a path with a version in it does not. */
export function startupBun(execPath: string = process.execPath, exists: (path: string) => boolean = existsSync): string {
  const at = /^(.+)\/runtime\/bun\/[^/]+\/bun$/.exec(execPath);
  const stable = at && join(at[1]!, 'bin', 'bun');
  return stable && exists(stable) ? stable : execPath;
}
