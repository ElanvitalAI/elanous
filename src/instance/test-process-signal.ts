// Imports nothing from the app: every start of the CLI asks this first, and a person's command pays only for reading this file.
import { existsSync, readFileSync, readlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { userInfo } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;
const RUNNERS: ReadonlySet<string> = new Set(['bun', 'bunx', 'node', 'deno', 'tsx', 'eln', 'elanous']);

/** Only a program that runs a test itself. The name of a test file stands on many other command lines: a shell with a script in it, an editor, a sender that
 *  gives the test to another server (`eln offload run -- bun test a.test.ts`); what such a program starts is a real run. */
export function isTestCommandLine(args: readonly string[]): string | null {
  const bin = basename(args[0] ?? '').toLowerCase().replace(/\.exe$/, '');
  if (!RUNNERS.has(bin)) return null;
  const end = args.indexOf('--'), own = args.slice(1, end < 0 ? undefined : end), words = own.filter(arg => !arg.startsWith('-'));
  const main = words[0] === 'run' ? words[1] : words[0];
  if (main === 'test') return own.some(arg => TEST_FILE.test(arg)) ? 'ancestor=test-file' : bin === 'bun' || bin === 'bunx' ? 'ancestor=bun-test' : null;
  if (main && TEST_FILE.test(main)) return 'ancestor=test-file';
  const simIdx = own.indexOf('sim');
  if (simIdx >= 0 && own[simIdx + 1] === 'run' && (bin === 'eln' || bin === 'elanous' || /(?:^|[\\/])(?:elanous\.mjs|src[\\/]index\.ts)$/.test(main ?? ''))) return 'ancestor=sim-run';
  if (main === 'scripts/test-deterministic.ts' || main?.endsWith('/test-deterministic.ts')) return 'ancestor=test-deterministic';
  return null;
}

/** `group`: its process group · `front`: the group that holds its terminal now (none = 0 or less). */
export interface ProcessRow { readonly ppid: number; readonly group: number; readonly front: number; readonly args: string[] }

function readProcParentAndArgs(pid: number): ProcessRow | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const close = stat.lastIndexOf(')');
    if (close < 0) return null;
    const field = stat.slice(close + 2).trimStart().split(/\s+/), ppid = Number(field[1]);
    if (!Number.isInteger(ppid) || ppid < 0) return null;
    const raw = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
    const args = raw.split('\0').filter(Boolean);
    return { ppid, group: Number(field[2]), front: Number(field[5]), args };
  } catch {
    return null;
  }
}

interface MacAsk { proc_pidinfo(pid: number, kind: number, arg: number, out: Uint8Array, size: number): number; sysctl(name: Int32Array, n: number, out: Uint8Array, size: BigUint64Array, to: null, len: number): number }
let mac: MacAsk | null | undefined;
/** The system's own answer, without starting a program: a `ps` for each parent took 15 ms to seconds on a busy Mac, this less than 1 ms for all of them. */
function askMac(): MacAsk | null {
  if (mac !== undefined) return mac;
  try {
    const { dlopen } = createRequire(import.meta.url)('bun:ffi') as { dlopen(path: string, symbols: object): { symbols: unknown } };
    mac = dlopen('/usr/lib/libSystem.B.dylib', { proc_pidinfo: { args: ['i32', 'i32', 'u64', 'ptr', 'i32'], returns: 'i32' }, sysctl: { args: ['ptr', 'u32', 'ptr', 'ptr', 'ptr', 'u64'], returns: 'i32' } }).symbols as MacAsk;
  } catch { mac = null; }
  return mac;
}
const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

function readMacParentAndArgs(pid: number): ProcessRow | null {
  const ask = askMac(), row = new Uint8Array(136);                       // struct proc_bsdinfo; pbi_ppid stands at 16
  if (!ask || ask.proc_pidinfo(pid, 3, 0, row, row.length) !== row.length) return null;
  // … pbi_pgid at 100, e_tpgid (the group in front of its terminal) at 112.
  const view = new DataView(row.buffer), ppid = view.getUint32(16, true), group = view.getUint32(100, true), front = view.getInt32(112, true), out = new Uint8Array(1 << 20), size = new BigUint64Array([BigInt(out.length)]);
  // KERN_PROCARGS2: how many arguments, the path of the program, padding, the arguments. Another user's process does not tell: it is passed over.
  if (ask.sysctl(new Int32Array([1, 49, pid]), 3, out, size, null, 0) !== 0) return { ppid, group, front, args: [] };
  const all = text(out.subarray(4, Number(size[0]))), from = all.slice(all.indexOf('\0')).replace(/^\0+/, '');
  return { ppid, group, front, args: from.split('\0').slice(0, new DataView(out.buffer).getInt32(0, true)) };
}

/** One process of this computer, without starting a program. Null: gone, or this system does not tell (Windows). */
export function readProcess(pid: number): ProcessRow | null {
  return process.platform === 'linux' ? readProcParentAndArgs(pid) : process.platform === 'darwin' ? readMacParentAndArgs(pid) : null;
}

/** Our own source tree: the released package carries neither file of `test/`. A customer who tests a project of his own is never inside it. */
export function inOwnTree(dir: string): boolean {
  for (let at = dir; ; at = dirname(at)) {
    if (existsSync(join(at, 'test/preload-isolation.ts')) && existsSync(join(at, 'src/instance/test-process-signal.ts'))) return true;
    if (dirname(at) === at) return false;
  }
}

/** Where a process stands, or '' when nobody can tell. Asked only about a program that runs a test. */
function standsIn(pid: number): string {
  try {
    if (process.platform === 'linux') return readlinkSync(`/proc/${pid}/cwd`);
    const ask = process.platform === 'darwin' ? askMac() : null, row = new Uint8Array(2352);   // struct proc_vnodepathinfo; the path of the working folder stands at 152
    return ask && ask.proc_pidinfo(pid, 9, 0, row, row.length) === row.length ? text(row.subarray(152, 152 + 1024)).split('\0')[0]! : '';
  } catch { return ''; }
}

/** Can a test of ours have started this program at all? A customer's computer has neither our source tree under the working folder nor the work trees of our
 *  servers, and there nothing more is asked. A test that also changed HOME does not reach the installed settings. */
function testsLiveHere(): boolean {
  try { return inOwnTree(process.cwd()) || existsSync(join(process.env.HOME?.trim() || userInfo().homedir, '.elanous', 'worktrees')); } catch { return false; }
}

const ownModuleDir = (): string => dirname(fileURLToPath(import.meta.url));

/** Walk ancestor processes when a child lost its env test markers (cleaned env). A test counts when this program runs from our source tree (`own`) or
 *  when the program that runs the test stands in it: an installed `eln` that somebody's own test calls is a real run. All parents together may take
 *  `walkMs`; after that the start goes on as a real run. */
export function ancestorTestSignal(startPpid: number = process.ppid, own: boolean = inOwnTree(ownModuleDir()), walkMs = 300): string | null {
  if (!Number.isInteger(startPpid) || startPpid <= 1) return null;
  if (!own && !testsLiveHere()) return null;
  const seen = new Set<number>(), until = performance.now() + walkMs;
  const read = process.platform === 'linux' ? readProcParentAndArgs : process.platform === 'darwin' ? readMacParentAndArgs : () => null;
  let pid = startPpid;
  for (let depth = 0; depth < 16 && pid > 1 && !seen.has(pid) && performance.now() < until; depth++) {
    seen.add(pid);
    const info = read(pid);
    if (!info) break;
    const hit = isTestCommandLine(info.args);
    if (hit && (own || inOwnTree(standsIn(pid) || '/'))) return hit;
    pid = info.ppid;
  }
  return null;
}

/** Which signal marks this process as a test, or null for a real run.
 *  Measured under bun 1.4.2: `bun test` sets NODE_ENV=test unless the caller set another value, and `Bun.main` is the
 *  running test file (argv carries no «test» word). ELANOUS_TEST_HOME is set by the deterministic runner and inherited
 *  by children it spawns. ELANOUS_REMOTE_UNIVERSE=test|sim marks a test/sim parent's child on a worker host.
 *  When a test child is spawned with a cleaned environment (no NODE_ENV), ancestor inspection still finds the test runner. */
export function testProcessSignal(env: NodeJS.ProcessEnv = process.env, main: string | undefined = bunMain()): string | null {
  if (env.ELANOUS_TEST_RUNNER?.trim()) return 'ELANOUS_TEST_RUNNER';
  if (env.ELANOUS_SIMKIT_RUN_ID?.trim()) return 'ELANOUS_SIMKIT_RUN_ID';
  if (env.ELANOUS_TEST_HOME?.trim()) return 'ELANOUS_TEST_HOME';
  if (env.ELANOUS_SIM_UNIVERSE === '1') return 'ELANOUS_SIM_UNIVERSE=1';
  // REMOTE-CHILD-TEST-UNIVERSE: a test/sim parent's child on a worker host (src/worker/remote-universe.ts) never writes the
  // host's operational ledgers.
  if (env.ELANOUS_REMOTE_UNIVERSE === 'test' || env.ELANOUS_REMOTE_UNIVERSE === 'sim') return `ELANOUS_REMOTE_UNIVERSE=${env.ELANOUS_REMOTE_UNIVERSE}`;
  if (env.ELANOUS_UX_SIM_RUN_ID?.trim()) return 'ELANOUS_UX_SIM_RUN_ID';
  if (main && TEST_FILE.test(main)) return 'Bun.main=test-file';
  // Every test runner of the world sets these two, so an installed program looks at who runs the test.
  const usual = env.NODE_ENV === 'test' ? 'NODE_ENV=test' : env.BUN_TEST !== undefined ? 'BUN_TEST' : null;
  if (usual && (env !== process.env || inOwnTree(ownModuleDir()))) return usual;
  if (env === process.env && env.NODE_ENV !== 'production' && (env.NODE_ENV as string | undefined) !== '') return found === undefined ? found = ancestorTestSignal() : found;
  return null;
}

/** The parents of a process do not change what they are: they are read once, also when many doors ask. */
let found: string | null | undefined;

function bunMain(): string | undefined {
  try { return (globalThis as { Bun?: { main?: string } }).Bun?.main; } catch { return undefined; }
}
