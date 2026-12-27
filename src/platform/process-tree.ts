import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { detectLocale } from '../expression/locale.js';
import { psProcessStartMs } from '../process/ps-start.js';
import { scriptShell, type ShellAdapterDeps } from './default-shell.js';

export interface Kernel32Times {
  symbols: {
    OpenProcess: (access: number, inherit: number, pid: number) => unknown;
    GetProcessTimes: (handle: unknown, created: BigUint64Array, exited: BigUint64Array, kernel: BigUint64Array, user: BigUint64Array) => number;
    CloseHandle: (handle: unknown) => number;
  };
  close: () => void;
}

export interface ProcessTreeDeps extends ShellAdapterDeps {
  spawn?: (file: string, args: string[], options: SpawnOptions) => ChildProcess;
  spawnSync?: (file: string, args: string[], options: SpawnOptions) => { status: number | null; error?: Error };
  kill?: (pid: number, signal: NodeJS.Signals) => void;
  fallback?: () => void;
  creationTime?: (pid: number) => bigint | null;
  openKernel32?: (dllPath: string) => Kernel32Times;
}

export function treeOptions(deps: ProcessTreeDeps = {}) {
  return (deps.platform ?? process.platform) === 'win32'
    ? { windowsHide: true, detached: false } : { detached: true };
}

// scriptShell searches PATH and prefers sh. POSIX recipes historically pin the
// interpreter, so restrict lookup to its executable in the policy locations.
export function runnerShell(kind: 'bash' | 'sh', deps: ProcessTreeDeps = {}) {
  if (!treeOptions(deps).detached) return scriptShell(deps);
  return scriptShell({ ...deps, env: { PATH: '' }, existsSync(path) {
    if (posix.basename(path) !== kind) return false;
    if (deps.existsSync) return deps.existsSync(path);
    try {
      accessSync(path, constants.X_OK);
      return statSync(path).isFile();
    } catch {
      return false;
    }
  } });
}

const messages = {
  en: { 'needs-sh': 'A compatible script shell is required.', wrapper: 'This background task requires POSIX process groups.' },
  ko: { 'needs-sh': '스크립트를 실행할 호환 셸이 필요합니다.', wrapper: '이 백그라운드 작업에는 POSIX 프로세스 그룹이 필요합니다.' },
};
export function needsShellMessage(key: keyof typeof messages.en = 'needs-sh') {
  return messages[detectLocale() === 'ko' ? 'ko' : 'en'][key];
}

export function spawnScript(shell: Extract<ReturnType<typeof scriptShell>, { found: true }>, body: string,
  options: SpawnOptions, deps: ProcessTreeDeps = {}, args: string[] = []) {
  return (deps.spawn ?? spawn)(shell.path, [...shell.args, body, ...args], { ...options, ...treeOptions(deps) });
}

export function killTree(pid: number | undefined, signal: NodeJS.Signals, deps: ProcessTreeDeps = {}): void {
  if (!pid || !Number.isSafeInteger(pid) || pid <= 1) return;
  try {
    if (treeOptions(deps).detached) {
      (deps.kill ?? process.kill)(-pid, signal);
      return;
    }
    const result = (deps.spawnSync ?? spawnSync)('taskkill', ['/T', '/F', '/PID', String(pid)], { windowsHide: true });
    if (result.error) throw result.error;
    // Windows taskkill exit 128 means the process has already exited.
    if (result.status !== 0 && result.status !== 128) throw new Error(`taskkill exit ${result.status}`);
  } catch (error) {
    if (!deps.fallback) throw error;
    deps.fallback();
  }
}

// Native Windows has no ps. Without an identity the runner kills long-running
// commands as unverified and an external stop cannot safely target their PID.
export function treeProcessStartMs(pid: number, deps: Pick<ProcessTreeDeps, 'platform' | 'env' | 'creationTime' | 'openKernel32'> = {}): number | null {
  if (treeOptions(deps).detached) return psProcessStartMs(pid);
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0xffffffff) return null; // Windows DWORD
  const created = deps.creationTime ? deps.creationTime(pid) : windowsCreationTime(pid, deps);
  return created === null ? null : Number(created / 10000n) - 11644473600000; // FILETIME 100ns since 1601 → Unix ms
}

export function windowsCreationTime(pid: number, deps: Pick<ProcessTreeDeps, 'env' | 'openKernel32'> = {}): bigint | null {
  const windows = (deps.env ?? process.env).SystemRoot;
  if (!windows || !win32.isAbsolute(windows)) return null;
  const dllPath = win32.join(windows, 'System32', 'kernel32.dll');
  const kernel = deps.openKernel32 ? deps.openKernel32(dllPath) : (() => {
    const { dlopen } = require('bun:ffi') as typeof import('bun:ffi');
    return dlopen(dllPath, {
      OpenProcess: { args: ['u32', 'i32', 'u32'], returns: 'ptr' },
      GetProcessTimes: { args: ['ptr', 'buffer', 'buffer', 'buffer', 'buffer'], returns: 'i32' },
      CloseHandle: { args: ['ptr'], returns: 'i32' },
    }) as unknown as Kernel32Times;
  })();
  try {
    const handle = kernel.symbols.OpenProcess(0x1000, 0, pid); // PROCESS_QUERY_LIMITED_INFORMATION
    if (!handle) return null;
    try {
      const created = new BigUint64Array(1);
      const exited = new BigUint64Array(1);
      const kernelTime = new BigUint64Array(1);
      const userTime = new BigUint64Array(1);
      if (!kernel.symbols.GetProcessTimes(handle, created, exited, kernelTime, userTime)) return null;
      if (exited[0] !== 0n || created[0] === 0n) return null;
      return created[0]!;
    } finally { kernel.symbols.CloseHandle(handle); }
  } finally { kernel.close(); }
}

/** When a program began, also one this account may not open. After a restart Windows gives a number of ours to one of its services, and an
 *  ordinary account may not ask those (12-25: `nexus run` said «already running» and ended). Windows' own list of programs says it to everybody.
 *  Only for reading: a program that cannot be opened cannot be ended by us either. */
export function anyProcessStartMs(pid: number, deps: Parameters<typeof treeProcessStartMs>[1] & { programList?: () => Buffer | null } = {}): number | null {
  const own = treeProcessStartMs(pid, deps);
  if (own !== null || treeOptions(deps).detached || !Number.isSafeInteger(pid) || pid <= 0) return own;
  try {
    const list = (deps.programList ?? windowsProgramList)();
    // SYSTEM_PROCESS_INFORMATION, 64-bit: next entry at 0, CreateTime at 0x20, UniqueProcessId at 0x50
    for (let at = 0; list && at + 0x58 <= list.length;) {
      if (list.readBigUInt64LE(at + 0x50) === BigInt(pid)) {
        const created = list.readBigInt64LE(at + 0x20);
        return created > 0n ? Number(created / 10000n) - 11644473600000 : null;
      }
      const next = list.readUInt32LE(at);
      if (!next) return null;
      at += next;
    }
  } catch { /* unknown */ }
  return null;
}

function windowsProgramList(): Buffer | null {
  const windows = process.env.SystemRoot;
  if (!windows || !win32.isAbsolute(windows)) return null;
  const { dlopen } = require('bun:ffi') as typeof import('bun:ffi');
  const nt = dlopen(win32.join(windows, 'System32', 'ntdll.dll'), { NtQuerySystemInformation: { args: ['u32', 'buffer', 'u32', 'buffer'], returns: 'u32' } });
  try {
    const needed = new Uint32Array(1);
    let list = Buffer.alloc(1 << 20);
    for (let i = 0; i < 5; i += 1) {
      const status = nt.symbols.NtQuerySystemInformation(5, list, list.length, needed) >>> 0; // SystemProcessInformation
      if (status === 0) return list.subarray(0, needed[0]);
      if (status !== 0xc0000004) return null; // STATUS_INFO_LENGTH_MISMATCH: a longer list than there was room for
      list = Buffer.alloc(needed[0]! + 65_536);
    }
    return null;
  } finally { nt.close(); }
}
