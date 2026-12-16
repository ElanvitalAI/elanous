import { statSync } from 'node:fs';
import { win32 } from 'node:path';
import type { PosixShellDeps } from './default-shell.js';

export type SshHostEnv = Pick<PosixShellDeps, 'platform' | 'env' | 'existsSync'>;
export type SshTool = 'ssh' | 'scp';

function defaultIsFile(filePath: string): boolean {
  try { return statSync(filePath).isFile(); } catch { return false; }
}

const DRIVE_ROOTED_WIN_PATH = /^[A-Za-z]:[\\/]/;

function isDriveRootedWinPath(filePath: string): boolean {
  return DRIVE_ROOTED_WIN_PATH.test(filePath) && win32.isAbsolute(filePath);
}

function envCaseInsensitive(env: Readonly<Record<string, string | undefined>>, name: string): string | undefined {
  const upper = name.toUpperCase();
  return env[name] ?? Object.entries(env).find(([key]) => key.toUpperCase() === upper)?.[1];
}

/** Resolve Windows OpenSSH (System32\\OpenSSH first, then drive-rooted PATH fallback). POSIX stays unchanged. */
export function resolveSshExecutable(tool: SshTool = 'ssh', host: SshHostEnv = {}): string | null {
  if ((host.platform ?? process.platform) !== 'win32') return tool;
  const env = host.env ?? process.env;
  const exists = host.existsSync ?? defaultIsFile;
  const exe = `${tool}.exe`;
  const systemRoot = envCaseInsensitive(env, 'SystemRoot')?.trim() || envCaseInsensitive(env, 'WINDIR')?.trim();
  if (systemRoot && isDriveRootedWinPath(systemRoot)) {
    const systemSsh = win32.join(systemRoot, 'System32', 'OpenSSH', exe);
    if (exists(systemSsh)) return systemSsh;
  }
  const pathValue = envCaseInsensitive(env, 'PATH') ?? '';
  const fromPath = pathValue
    .split(win32.delimiter)
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter((dir) => isDriveRootedWinPath(dir))
    .map((dir) => win32.join(dir, exe))
    .find((file) => exists(file));
  return fromPath ?? null;
}

/** Actionable CLI error when Windows OpenSSH client is missing (no new UI strings). */
export function missingSshMessage(tool: SshTool = 'ssh'): string {
  return `${tool}.exe not found: install Windows OpenSSH Client (OpenSSH.Client) or run \`eln doctor\`.`;
}

/** Null device for OpenSSH -F / GlobalKnownHostsFile (NUL on Windows, /dev/null on POSIX). */
export function sshNullDevice(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'NUL' : '/dev/null';
}

/** Absolute path check for pinned known_hosts files (drive-rooted on Windows, /-rooted on POSIX). */
export function isAbsoluteSshPath(filePath: string, platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32' ? isDriveRootedWinPath(filePath) : filePath.startsWith('/');
}
