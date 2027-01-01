// MAKER-WRITE-WALL — S: the document maker of a verb runs `eln agent` inside a write boundary (bwrap · sandbox-exec) that opened only the work
// folder. C: the program could not write its own chat file and ended before it asked an AI. A: the parent makes one folder for this run and hands it
// over with the names that already exist (ELANOUS_SESSION_ROOT · TMPDIR); nothing under the state folder opens. What needs that folder says so here:
// a sign-in is renewed only where the new one can be kept, and an AI that is a separate program with a home of its own is passed over.
import { accessSync, constants, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { debug } from '../debug/log.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { resolveBwrapPath } from '../shell-primitive/sandbox.js';

export const SESSION_ROOT_ENV = 'ELANOUS_SESSION_ROOT';
/** The cleaning of old temporary folders knows this name (macrophage-hygiene.yaml test_folders): a parent that dies leaves it behind. */
export const MAKER_RUN_PREFIX = 'elanous-maker-';
export const NO_WALL_NOTE = 'ran without the write wall';

export { canBeSavedBeside } from '../storage/can-save-beside.js';

/** This process has its chats in a handed-over folder and may not write the state folder: it runs inside a maker's wall. */
export function insideWriteWall(env: NodeJS.ProcessEnv = process.env, stateFolder: () => string = effectiveInstanceRoot): boolean {
  if (!env[SESSION_ROOT_ENV]?.trim()) return false;
  try { accessSync(stateFolder(), constants.W_OK); return false; } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
}

export interface MakerRunFolder { readonly root: string; readonly env: Readonly<Record<string, string>>; readonly end: () => void }

/** The one folder besides the work folder this run may write. Only the parent that made it removes it. */
export function makeMakerRunFolder(base: string = tmpdir()): MakerRunFolder {
  const root = realpathSync(mkdtempSync(join(base, MAKER_RUN_PREFIX)));
  const sessions = join(root, 'sessions'), tmp = join(root, 'tmp');
  mkdirSync(sessions); mkdirSync(tmp);
  return { root, env: { [SESSION_ROOT_ENV]: sessions, TMPDIR: tmp }, end: () => {
    try { rmSync(root, { recursive: true, force: true }); } catch (error) { debug.log('verb.maker-wall', 'run-folder-stays', { error: String(error) }, { level: 'warn' }); }
  } };
}

export type WriteWall = { readonly wrap: (argv: readonly string[], writable: readonly string[]) => string[] } | { readonly missing: string };

/** The boundary this computer can really start, or why it cannot. A program that is there and may not make its boundary (no user namespaces, a
 *  boundary inside a boundary) counts as missing: it is started once with nothing in it. */
export function writeWallHere(platform: NodeJS.Platform = process.platform, trial: (argv: readonly string[]) => boolean = startsOnce): WriteWall {
  let wrap: (argv: readonly string[], writable: readonly string[]) => string[];
  if (platform === 'linux') {
    const bwrap = resolveBwrapPath();
    if (!bwrap) return { missing: 'bwrap is not installed' };
    wrap = (argv, writable) => [bwrap, '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', ...writable.flatMap((dir) => ['--bind', dir, dir]), '--unshare-pid', '--die-with-parent', '--', ...argv];
  } else if (platform === 'darwin') {
    const quoted = (dir: string): string => `(subpath "${dir.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}")`;
    wrap = (argv, writable) => ['/usr/bin/sandbox-exec', '-p',
      `(version 1)(allow default)(deny file-write*)(allow file-write* ${writable.map(quoted).join(' ')} (literal "/dev/null"))`, ...argv];
  } else return { missing: 'this system has none' };
  return trial(wrap(['/bin/sh', '-c', 'exit 0'], [])) ? { wrap } : { missing: `${platform === 'linux' ? 'bwrap' : 'sandbox-exec'} could not start here` };
}

function startsOnce(argv: readonly string[]): boolean {
  const tried = spawnSync(argv[0]!, argv.slice(1), { stdio: 'ignore', timeout: 10_000 }); // not-policy: an empty shell; only a hanging boundary meets it
  return tried.status === 0;
}
