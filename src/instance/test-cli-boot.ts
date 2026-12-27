// Refuse a test's CLI before any entry-point code can reach the installed app.
import { join, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { prodInstanceRoot } from './resolve.js';
import { extractConfigDirFlag } from '../cli/config-dir-flag.js';
import { bootstrapSimUniverse } from '../cli/sim-bootstrap.js';
import { extractTestStateDirFlag } from '../cli/test-state-dir-flag.js';
import { extractTestFlag } from '../cli/test-flag.js';
import { isInsideOpsRoot, physicalPath, testProcessSignal } from './test-write-guard.js';

/** A fleet server keeps its work trees under `~/.elanous/worktrees`. The `.elanous-test` folder of the source tree that runs is that tree's
 *  own scratch, never the installed settings. Without this every fleet work tree failed a test it had not touched (12-25). */
function inOwnScratch(path: string): boolean {
  const rel = relative(physicalPath(join(import.meta.dir, '..', '..', '.elanous-test')), physicalPath(path));
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`);
}

/** Only a process marked as a test is refused. A person's command from a source tree (`bun bin/elanous.mjs git …`) works on the installed
 *  settings by design. `--test` makes a separate folder itself, and stops by itself where it cannot. */
export function testCliBootRefusal(argv: readonly string[], env: NodeJS.ProcessEnv): string | undefined {
  if (!testProcessSignal(env)) return undefined;
  const unsafe = (path: string) => {
    const full = resolve(path === '~' ? homedir() : path.startsWith('~/') ? join(homedir(), path.slice(2)) : path);
    return isInsideOpsRoot(full) && !inOwnScratch(full);
  };
  const config = extractConfigDirFlag(argv).dir;
  const testFlag = extractTestFlag(argv);
  // --test replaces the inherited state folder; without it both folders in use are read, and none at all means the user's own.
  const used = (testFlag.found ? [config, testFlag.globalExplicitDir] : [config, extractTestStateDirFlag(argv).dir ?? env.ELANOUS_STATE_DIR?.trim()])
    .filter((path): path is string => !!path);
  if (!used.length && !testFlag.found) used.push(prodInstanceRoot());
  if (!used.some(unsafe)) return undefined;
  return '[test-guard] refused: a separate test settings folder is required; provide --test, --config-dir or ELANOUS_STATE_DIR outside the installed app settings folder.';
}

/** Both entries (bin/elanous.mjs and src/index.ts) ask this before they load the CLI. */
export function guardTestCliBoot(): void {
  if (!testCliBootRefusal(process.argv, process.env)) return;
  bootstrapSimUniverse(process.argv, process.env);
  const refusal = testCliBootRefusal(process.argv, process.env);
  if (refusal) { console.error(refusal); process.exit(1); }
}
