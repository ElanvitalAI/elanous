import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';

export function statusBufferBytes(value: unknown): number {
  // Safety limits in MiB. Missing policy uses the lower bound.
  const mib = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : 0;
  return Math.min(128, Math.max(4, mib)) * 1024 * 1024;
}

export function tailnetStatusBufferLimit(): number {
  try {
    const path = resolve(import.meta.dir, '../../graphs/policies/tailnet-status.yaml');
    return statusBufferBytes(parse(readFileSync(path, 'utf8'))?.max_buffer_mib);
  } catch { return statusBufferBytes(undefined); }
}

export const isStatusJson = (args: readonly string[]) =>
  args.length === 2 && args[0] === 'status' && args[1] === '--json';

/** Never pass partial output to a parser. Bun can report status 0 alongside ENOBUFS. */
export function spawnTailnetStatus(options: {
  binary?: string; timeout?: number; env?: NodeJS.ProcessEnv; args?: readonly string[];
} = {}) {
  const maxBuffer = tailnetStatusBufferLimit();
  const result = spawnSync(options.binary ?? (process.platform === 'win32' ? 'tailscale.exe' : 'tailscale'), options.args ?? ['status', '--json'], {
    encoding: 'utf8', windowsHide: true, timeout: options.timeout ?? 10_000,
    env: options.env, maxBuffer, killSignal: 'SIGKILL',
  });
  const bytes = Buffer.byteLength(result.stdout ?? '');
  const error = result.error ?? (bytes > maxBuffer ? Object.assign(new Error('Output too large'), { code: 'ENOBUFS' }) : undefined);
  return { signal: result.signal, status: error ? null : result.status, bytes, error, stderr: result.stderr ?? '',
    stdout: !error && result.status === 0 ? result.stdout ?? '' : '' };
}
