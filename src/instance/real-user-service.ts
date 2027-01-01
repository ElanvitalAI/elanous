// A run that keeps its data in a test or work folder never touches the background service of the person who owns the computer.
// 12-27: a goal run inside a work folder called `nexus install`; the unit in the real home then pointed at that folder and
// restarted every 13 seconds, thousands of times, after the folder was gone. HOME stays the real one in such a run, so the
// place of the service file says nothing — the state folder does.
import { existsSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join, relative, resolve, sep } from 'node:path';
import { elanousStateDir } from './cli-bin.js';
import { inOwnTree } from './test-process-signal.js';
import { opsRoots, physicalPath, testProcessSignal } from './test-write-guard.js';

const TEST_FOLDER = '.elanous-test';
const WORK_FOLDERS = '.worktrees';
const TEMP_ROOTS = ['/tmp', '/var/tmp', '/var/folders'];
const SYSTEM_BINS: ReadonlySet<string> = new Set(['/bin', '/sbin', '/usr/bin', '/usr/sbin', '/usr/local/bin', '/run/current-system/sw/bin']);

const under = (root: string, path: string): boolean => {
  const rel = relative(root, path);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith(sep));
};

/** Why `stateDir` is a folder that comes and goes (test universe · work folder · temporary folder), or null for a lasting one. */
export function passingStateFolder(stateDir: string): 'test' | 'work' | 'temporary' | null {
  for (const path of new Set([resolve(stateDir), physicalPath(stateDir)])) {
    const parts = path.split(sep);
    if (parts.includes(TEST_FOLDER)) return 'test';
    if (parts.includes(WORK_FOLDERS)) return 'work';
    // A linked work tree has a `.git` file, not a folder. A home folder kept in git has a folder and stays a home folder.
    for (let at = path; dirname(at) !== at; at = dirname(at)) {
      try { if (statSync(join(at, '.git')).isFile()) return 'work'; } catch { /* no .git here */ }
    }
    if (inOwnTree(path)) return 'work';
    if ([...TEMP_ROOTS, tmpdir()].some((root) => under(root, path) || under(physicalPath(root), path))) return 'temporary';
  }
  return null;
}

/** A scene that moved HOME and put its own service program first in PATH reaches nothing real. */
function wholeStandIn(command: string, env: NodeJS.ProcessEnv): boolean {
  const home = physicalPath(homedir());
  if (opsRoots().some((root) => dirname(root) === home)) return false;
  const dir = (env.PATH ?? '').split(delimiter).find((at) => at && existsSync(join(at, command)));
  return dir !== undefined && !SYSTEM_BINS.has(resolve(dir));
}

/** One line for the person when this process must leave the real user service alone; null when it may go on. */
export function refuseRealUserService(opts: { command: 'launchctl' | 'systemctl'; stateDir?: string; env?: NodeJS.ProcessEnv }): string | null {
  const env = opts.env ?? process.env;
  const stateDir = opts.stateDir ?? elanousStateDir(env);
  const kind = passingStateFolder(stateDir);
  if (!kind && !testProcessSignal()) return null;
  if (wholeStandIn(opts.command, env)) return null;
  const why = kind ? `this Elanous keeps its data in a ${kind} folder (${stateDir})` : 'this Elanous was started by a test';
  return `${why}, so the background service of this computer was left as it is. To change that service, run the command without --test, --config-dir and ELANOUS_STATE_DIR.`;
}
