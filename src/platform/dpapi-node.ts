import { spawnWindowsPowerShell } from './win-powershell-child.cjs';
import { execFile, type ExecFileOptionsWithStringEncoding } from 'node:child_process';
import { win32 } from 'node:path';
import type { Dpapi } from './dpapi.js';

export interface AsyncDpapi {
  available: Dpapi['available'];
  unprotect(bytes: Uint8Array): Promise<Uint8Array>;
}

type Run = (
  file: string, args: string[], options: ExecFileOptionsWithStringEncoding,
  callback: (error: Error | null, stdout: string) => void,
) => Pick<ReturnType<typeof execFile>, 'stdin'>;

const unprotect = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -AssemblyName System.Security',
  '$cipher = [Convert]::FromBase64String([Console]::In.ReadToEnd())',
  "$clear = [Security.Cryptography.ProtectedData]::Unprotect($cipher, $null, 'CurrentUser')",
  '[Console]::Write([Convert]::ToBase64String($clear))',
].join('\n');

export function createNodeDpapi(
  timeoutMs: number,
  platform = process.platform,
  systemRoot = process.env.SystemRoot,
  run: Run = execFile,
): AsyncDpapi {
  return {
    available: () => platform === 'win32',
    async unprotect(bytes) {
      if (platform !== 'win32' || !systemRoot || !win32.isAbsolute(systemRoot)) {
        throw new Error('Windows DPAPI is unavailable');
      }
      const file = win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      return new Promise<Uint8Array>((resolve, reject) => {
        const failure = () => reject(new Error('Windows DPAPI process failed'));
        try {
          const child = spawnWindowsPowerShell((exe, args, env) => run(exe, args, {
            env, encoding: 'utf8', windowsHide: true, timeout: timeoutMs,
          }, (error, stdout) => {
            if (error) return failure();
            const clear = Buffer.from(stdout, 'base64');
            if (!clear.length || clear.toString('base64') !== stdout) return failure();
            resolve(clear);
          }), ['-NoProfile', '-NonInteractive', '-Command', unprotect], process.env, file);
          if (!child.stdin) return failure();
          child.stdin.on('error', failure);
          child.stdin.end(Buffer.from(bytes).toString('base64'));
        } catch {
          failure();
        }
      });
    },
  };
}
