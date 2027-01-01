import { closeSync, openSync, readFileSync, realpathSync, renameSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

// flock follows the directory inode, including across a rename. No heartbeat,
// stale PID cleanup or inherited child descriptor is needed.
export function directoryLease(path: string, exclusive: boolean): (() => void) | null {
  if (process.platform === 'win32') return null;
  const { dlopen, FFIType } = require('bun:ffi') as typeof import('bun:ffi');
  const lib = dlopen(process.platform === 'darwin' ? 'libSystem.B.dylib' : 'libc.so.6',
    { flock: { args: [FFIType.int, FFIType.int], returns: FFIType.int } });
  const fd = openSync(path, 'r');
  try {
    if (lib.symbols.flock(fd, (exclusive ? 2 : 1) | 4) === 0) return () => closeSync(fd);
    closeSync(fd);
    return null;
  } finally { lib.close(); }
}

export function pinInstalledEntry(bin: string) {
  const dir = resolve(bin, '../../..');
  if (process.platform === 'win32' || basename(dirname(dir)) !== 'versions') return;
  dropOtherVersionRoot(dir);
  const release = directoryLease(dir, false);
  if (!release) throw Error('Installed version is being retired. Retry through current.');
  process.once('exit', release);
}

/** CLI-READS-ITS-OWN-VERSION: a graph run of the version before an install stamps its own code root (ELANOUS_RUNTIME_ROOT) on every child. `eln` in that
 * child is already the new version, and read its policy files from the old folder: a file the old version does not have stopped the command
 * (12-23 08:39, `trigger register` after the HQ install). An installed CLI reads its own folder; a root outside the installed versions stays. */
function dropOtherVersionRoot(dir: string) {
  const stamped = process.env.ELANOUS_RUNTIME_ROOT?.trim();
  if (!stamped) return;
  let root = resolve(stamped);
  try { root = realpathSync(root); } catch { /* a version that is gone: compared by name */ }
  const version = resolve(root, '../..');
  if (basename(root) === 'elanous' && dirname(version) === dirname(dir) && version !== dir) process.env.ELANOUS_RUNTIME_ROOT = resolve(dir, 'node_modules/elanous');
}

// ELN-COMPILED-AT-INSTALL: an installed CLI whose version was compiled after its install goes on in that file (same process, same Bun).
// It lives in this module because every `eln` reads it first anyway: one more file would be one more read for each command.
/** Under this name every reader of a process list (`… /bin/elanous.mjs loop trigger tick`) still knows the command. */
export const COMPILED = 'compiled/bin/elanous.mjs', COMPILED_READY = 'compiled/ready.json';
export interface CompiledReady { bun: string; platform: string; roots: string[]; bytes: number;
  /** the source files the compiled file holds as entries: a node script outside this list runs from source, that one start only */ scripts?: string[] }

type Env = Record<string, string | undefined>;
export interface CompiledCall { packageBin: string; argv: readonly string[]; execArgv: readonly string[]; env: Env; bun: string; platform: string; /** a parent listens on this process's message channel */ channel: boolean }

/** COMPILED-START-WITH-CONFIG-DIR: `--config-dir <dir>` (or `--config-dir=<dir>`) may stand before the command name: it chooses the state folder and says
 *  nothing about the command. Where the command's own words begin in argv. Any other flag there keeps the source, as before. */
export function commandStart(argv: readonly string[]): number {
  let at = 2;
  for (;;) {
    const word = argv[at];
    if (word === '--config-dir' && argv[at + 1] !== undefined) at += 2;
    else if (word?.startsWith('--config-dir=')) at += 1;
    else return at;
  }
}

/** The compiled file this call may go on in · null = run the source. */
export function compiledCli(call: CompiledCall): string | null {
  const { env } = call, dir = resolve(call.packageBin, '../../..');
  // The build fixes NODE_ENV to `production`: a run under a test must stay in the source, where its guards read the real value.
  if (env.ELANOUS_COMPILED_CLI === '0' || (env.NODE_ENV && env.NODE_ENV !== 'production')) return null;
  // Bun's own flags and a parent's message channel do not pass through the exec. Bun takes NODE_CHANNEL_FD out of the environment before our first
  // line, so the channel itself is asked: on 12-26 the guardian's pulse lost its watchdog this way and every pulse of HQ ended at its start.
  if (call.execArgv.length || call.channel || env.NODE_CHANNEL_FD || env.BUN_OPTIONS || basename(call.argv[1] ?? '') !== 'elanous.mjs') return null;
  try {
    const ready = JSON.parse(readFileSync(join(dir, COMPILED_READY), 'utf8')) as CompiledReady;
    const file = join(dir, COMPILED);
    if (!Number.isSafeInteger(ready.bytes) || ready.bytes <= 0) return null;
    const stat = statSync(file);
    const at = commandStart(call.argv);
    // a node script is found by its place in argv (bin/elanous.mjs): with a flag before it, it is an ordinary command and stays in the source
    if (at > 2 && call.argv[at] === 'node-script') return null;
    return ready.bun === call.bun && ready.platform === call.platform && ready.roots.some(r => r.split(' ').every((word, i) => call.argv[at + i] === word)) && stat.isFile() && stat.size === ready.bytes && !leftOut(ready, call.argv) ? file : null;
  } catch { return null; } // not compiled, or cut short
}

/** COMPILED-ONE-SCRIPT-NOT-ALL: `node-script <file>` with a file the compiled one does not hold. On 12-25 one such script put the compiled file of HQ aside
 *  at 12:49, and every other command ran from source. */
const leftOut = (ready: CompiledReady, argv: readonly string[], at = commandStart(argv)): boolean => argv[at] === 'node-script' && !ready.scripts?.includes(argv[at + 1] ?? '');

/** The script this process runs from source only because the compiled file does not hold it · null = another reason or none. */
export function scriptLeftOut(packageBin: string, argv: readonly string[] = process.argv): string | null {
  try { return leftOut(JSON.parse(readFileSync(join(resolve(packageBin, '../../..'), COMPILED_READY), 'utf8')) as CompiledReady, argv) ? argv[3] ?? '' : null; } catch { return null; }
}

const compiled = (): boolean => 'isStandaloneExecutable' in Bun && Bun.isStandaloneExecutable === true;

export function enterCompiledCli(packageBin: string): void {
  if (!Bun.isMainThread || compiled() || typeof process.execve !== 'function') return;
  const file = compiledCli({ packageBin, argv: process.argv, execArgv: process.execArgv, env: process.env, bun: Bun.version, platform: `${process.platform}-${process.arch}`, channel: typeof process.send === 'function' });
  // One word for whoever reads a process's environment or a log of it: which of the two this command started as.
  process.env.ELANOUS_CLI_STARTED = file ? 'compiled' : 'source';
  if (!file) return;
  try { process.execve(process.execPath, [process.execPath, `--aot-program-file=${file}`, ...process.argv.slice(2)], process.env); } catch { /* the source runs */ }
}

/** What a node script that was read but did nothing ends with (node-script.ts). */
export const NOT_STARTED = 'ERR_NODE_SCRIPT_NOT_STARTED';

/** A module the compiled file cannot load, or a script that does not start in it, is a fault of the file: put it aside, so the next command runs from source. */
export function putCompiledAside(packageBin: string, error: unknown, isCompiled = compiled()): boolean {
  if (!isCompiled || !['ERR_MODULE_NOT_FOUND', NOT_STARTED].includes((error as { code?: string } | null)?.code ?? '')) return false;
  const ready = join(resolve(packageBin, '../../..'), COMPILED_READY);
  try { renameSync(ready, `${ready}.aside`); return true; } catch { return false; }
}
