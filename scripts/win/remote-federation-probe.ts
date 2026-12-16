/**
 * WIN-NATIVE-REMOTE-FEDERATION — real-hardware read-only Windows OpenSSH + HTTP probe.
 *
 * Run by HQ on a native Windows PC in an isolated HOME/temp directory:
 *   bun scripts/win/remote-federation-probe.ts --host <ssh-alias> [--url <tailnet-els-url>]
 *
 * Read-only only: executes `uname -s && eln --version` over Windows OpenSSH (BatchMode, ControlPath=none)
 * and optionally reads `GET <url>/els/ls`. Never writes remotely, never prints tokens or host keys.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { missingSshMessage, resolveSshExecutable } from '../../src/platform/ssh-command.js';

const execFileAsync = promisify(execFile);

function readArg(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  if (index < 0) return undefined;
  const value = process.argv[index + 1]?.trim();
  return value ? value : undefined;
}

export function sanitizeOutput(text: string): string {
  return text
    .replace(/-----BEGIN [A-Z ]+PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+PRIVATE KEY-----/g, '[redacted]')
    .replace(/(?:ssh-(?:ed25519|rsa|ecdsa)|ecdsa-sha2-nistp\d+|sk-(?:ssh|ecdsa)-[A-Za-z0-9@._-]+)\s+[A-Za-z0-9+/=]+/g, '[redacted-host-key]')
    .replace(/SHA256:[A-Za-z0-9+/]+=*|MD5:[a-f0-9]{2}(?::[a-f0-9]{2})+/gi, '[redacted-host-key]')
    .replace(/[a-f0-9]{64}/gi, '[redacted-token]')
    .trim();
}

export function sshProbeFailure(error: unknown) {
  const err = error as NodeJS.ErrnoException & { code?: number | string; killed?: boolean; signal?: string };
  const timedOut = Boolean(err.killed || err.signal === 'SIGTERM' || err.signal === 'SIGKILL');
  return {
    ok: false,
    exitCode: typeof err.code === 'number' ? err.code : null,
    timedOut,
    reason: sanitizeOutput(err.message).slice(0, 160),
  };
}

async function main(): Promise<void> {
  const host = process.argv.includes('--host') ? readArg('--host') : process.env.ELANOUS_PROBE_HOST?.trim();
  const elsUrl = readArg('--url') ?? process.env.ELANOUS_PROBE_URL?.trim();
  if (!host || host.startsWith('-') || /[\s;&|`$<>]/.test(host)) {
    console.error('Usage: bun scripts/win/remote-federation-probe.ts --host <ssh-alias> [--url <els-base-url>]');
    process.exit(2);
  }

  const sshExe = resolveSshExecutable('ssh');
  if (!sshExe) {
    console.log(JSON.stringify({
      ok: false,
      platform: process.platform,
      sshExe: null,
      reason: missingSshMessage('ssh'),
    }));
    process.exit(1);
  }

  let sshProbe: { ok: boolean; exitCode: number | null; timedOut: boolean; remoteOs?: string; elanousVersion?: string; reason?: string };
  try {
    const { stdout } = await execFileAsync(sshExe, [
      '-o', 'BatchMode=yes',
      '-o', 'ConnectTimeout=5',
      '-o', 'ControlPath=none',
      '--',
      host,
      'uname -s; eln --version 2>/dev/null || echo eln-absent',
    ], { encoding: 'utf8', timeout: 15_000, maxBuffer: 64 * 1024, windowsHide: true });
    const lines = sanitizeOutput(stdout).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    sshProbe = {
      ok: true,
      exitCode: 0,
      timedOut: false,
      remoteOs: lines[0] ?? 'unknown',
      elanousVersion: lines[1] ?? 'unknown',
    };
  } catch (error) {
    sshProbe = sshProbeFailure(error);
  }

  let httpProbe: { ok: boolean; status?: number; panes?: number; reason?: string } | undefined;
  if (elsUrl) {
    try {
      const target = new URL('/els/ls', elsUrl);
      const res = await fetch(target, { signal: AbortSignal.timeout(5_000), redirect: 'manual' });
      let panes: number | undefined;
      if (res.ok) {
        const body = await res.json() as { panes?: unknown[] };
        if (Array.isArray(body?.panes)) panes = body.panes.length;
      }
      httpProbe = { ok: res.ok, status: res.status, ...(panes !== undefined ? { panes } : {}) };
    } catch (error) {
      httpProbe = { ok: false, reason: sanitizeOutput(error instanceof Error ? error.message : String(error)).slice(0, 160) };
    }
  }

  const ok = sshProbe.ok && (!httpProbe || httpProbe.ok);
  console.log(JSON.stringify({
    ok,
    platform: process.platform,
    sshExe,
    hostAlias: host,
    sshProbe,
    ...(httpProbe ? { httpProbe } : {}),
  }));
  process.exit(ok ? 0 : 1);
}

if (import.meta.main) void main();
