// START-LOADS-ON-WINDOWS — 12-31: one file opened libc.so.6 while it loaded, src/index.ts loads that file at every start, and Elanous did not start on
// any Windows computer for three hours. Every check ran on Linux and macOS and was green. This loads the program and its service as a Windows computer
// would: no system library, no program, no place that only Unix has. It follows what is really loaded, not a list of words.
import { expect, mock, test } from 'bun:test';
import * as realFs from 'node:fs';
import * as realChild from 'node:child_process';
import * as realFfi from 'bun:ffi';

const ENTRIES = ['src/index.ts', 'src/nexus/index.ts', 'src/nexus/api/http-server.ts'];
const UNIX_ONLY = /^\/(etc|proc|dev|usr|bin|sbin|sys|run|opt|Library|System|Applications)(\/|$)/;
const ROOT = `${import.meta.dir}/../..`;
const found: string[] = [];
let loading = false;
type Any = (...args: unknown[]) => unknown;

/** The two places of our own code nearest to the call. */
const calledFrom = (): string => (new Error().stack ?? '').split('\n').filter(line => /\/(src|scripts|apps|plugins)\//.test(line) && !line.includes('start-loads-on-windows'))
  .slice(0, 2).map(line => line.replace(/^.*?\/(?=(src|scripts|apps|plugins)\/)/, '').replace(/\)$/, '')).join(' ← ');
const program = (first: unknown): string => String(Array.isArray(first) ? first[0] : (first as { cmd?: string[] })?.cmd?.[0] ?? first).split(' ')[0]!;
const started = (first: unknown): void => { if (loading) found.push(`starts the program ${program(first)}: ${calledFrom()}`); };

const fs = { ...realFs }, child = { ...realChild }, ffi = { ...realFfi };
mock.module('bun:ffi', () => ({ ...ffi, dlopen: (...args: unknown[]) => {
  if (!loading) return (ffi.dlopen as Any)(...args);
  found.push(`opens the library ${args[0]}: ${calledFrom()}`);
  throw new Error(`Failed to open library "${args[0]}"`);
} }));

const starts = Object.fromEntries((['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'] as const)
  .map(name => [name, (...args: unknown[]) => { started(args[0]); return (child[name] as Any)(...args); }]));
for (const name of ['node:child_process', 'child_process']) mock.module(name, () => ({ ...child, ...starts, default: { ...child, ...starts } }));

// A Unix-only place is missing here, as it is on Windows. Code that expects this is right; code that does not stops the load below.
const reads = Object.fromEntries((['readFileSync', 'openSync', 'statSync', 'lstatSync', 'readdirSync', 'realpathSync', 'readlinkSync', 'accessSync', 'existsSync'] as const).map(name => [name, Object.assign((...args: unknown[]) => {
  if (!loading || typeof args[0] !== 'string' || !UNIX_ONLY.test(args[0]) || args[0].startsWith(process.cwd())) return (fs[name] as Any)(...args);
  if (name === 'existsSync') return false;
  if ((args[1] as { throwIfNoEntry?: boolean } | undefined)?.throwIfNoEntry === false) return undefined;
  throw Object.assign(new Error(`ENOENT: no such file or directory, ${name} '${args[0]}'`), { code: 'ENOENT' });
}, fs[name])]));
for (const name of ['node:fs', 'fs']) mock.module(name, () => ({ ...fs, ...reads, default: { ...fs, ...reads } }));

/** Loads `entry` as a Windows computer does. Answers what it opened or started, and what stopped it. */
async function loadedOnWindows(entry: string): Promise<string[]> {
  const platform = process.platform, spawn = Bun.spawn, spawnSync = Bun.spawnSync;
  found.length = 0; loading = true;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  Object.assign(Bun, {
    spawn: (...args: unknown[]) => { started(args[0]); return (spawn as Any)(...args); },
    spawnSync: (...args: unknown[]) => { started(args[0]); return (spawnSync as Any)(...args); },
  });
  try { await import(entry); } catch (error) { found.push(`does not load: ${(error as Error).message.split('\n')[0]}`); } finally {
    loading = false; Object.defineProperty(process, 'platform', { value: platform }); Object.assign(Bun, { spawn, spawnSync });
  }
  return [...new Set(found)]; // one start may pass two of the doors above
}

test('the check sees a library, a program and a place that is not there, and lets careful code pass', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/start-loads-`);
  const load = (name: string, text: string) => { fs.writeFileSync(`${dir}/${name}.ts`, text); return loadedOnWindows(`${dir}/${name}.ts`); };
  try {
    expect(await load('library', "import { dlopen } from 'bun:ffi'; export const lib = dlopen('libc.so.6', {});"))
      .toEqual([expect.stringContaining('opens the library libc.so.6'), expect.stringContaining('does not load')]);
    expect(await load('program', "import { spawnSync } from 'node:child_process'; spawnSync('true'); Bun.spawnSync(['echo']);"))
      .toEqual([expect.stringContaining('starts the program true'), expect.stringContaining('starts the program echo')]);
    expect(await load('place', "import { readFileSync } from 'node:fs'; export const text = readFileSync('/etc/hosts', 'utf8');"))
      .toEqual([expect.stringContaining('does not load: ENOENT')]);
    expect(await load('careful', "import { existsSync } from 'node:fs'; export const linux = existsSync('/etc/hosts'); export const open = () => import('bun:ffi');"))
      .toEqual([]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

for (const entry of ENTRIES) test(`${entry} loads on a Windows computer`, async () => {
  expect(await loadedOnWindows(`${ROOT}/${entry}`)).toEqual([]);
}, 120_000);
