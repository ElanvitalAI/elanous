// ZERO-SETUP-REMOTE-WEB-REACH (0.4.12):
// Reachable remote web setup guidance for headless VMs / OrbStack / jump-host SSH sessions:
// - Parses SSH_CONNECTION (<client_ip> <client_port> <server_ip> <server_port>) and optional ProxyJump
//   to build an actually reachable `ssh [-J <jump>] [-p <port>] -L <port>:localhost:<port> <user>@<host>` command.
// - Recommends terminal setup default (`eln setup --terminal`) when nested/headless friction is detected.
// - Provides short-lived single-use setup tokens and masks raw setup tokens in terminal output.

import { randomBytes, timingSafeEqual } from 'node:crypto';

export interface ParsedSshConnection {
  readonly clientIp: string;
  readonly clientPort: number;
  readonly serverIp: string;
  readonly serverPort: number;
}

export interface RemoteTunnelPlan {
  readonly command: string;
  readonly targetHost: string;
  readonly proxyJump: string | null;
  readonly recommendTerminalSetup: boolean;
  readonly conciseHint: string;
}

const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const IPV6_RE = /^[0-9a-fA-F:]+$/;

function isIpLiteral(value: string): boolean {
  return IPV4_RE.test(value) || (value.includes(':') && IPV6_RE.test(value));
}

function isPrivateOrContainerIp(ip: string): boolean {
  return (
    ip.startsWith('10.') ||
    ip.startsWith('192.168.') ||
    /^172\.(?:1[6-9]|2\d|3[0-1])\./.test(ip) ||
    ip.startsWith('127.') ||
    ip === '::1'
  );
}

export function parseSshConnection(raw: string | undefined): ParsedSshConnection | null {
  if (!raw) return null;
  const parts = raw.trim().split(/\s+/);
  if (parts.length !== 4) return null;
  const [clientIp, clientPortRaw, serverIp, serverPortRaw] = parts as [string, string, string, string];
  const clientPort = Number(clientPortRaw);
  const serverPort = Number(serverPortRaw);
  if (!isIpLiteral(clientIp) || !isIpLiteral(serverIp)) return null;
  if (!Number.isInteger(clientPort) || clientPort < 1 || clientPort > 65535) return null;
  if (!Number.isInteger(serverPort) || serverPort < 1 || serverPort > 65535) return null;
  return { clientIp, clientPort, serverIp, serverPort };
}

export function buildRemoteTunnelPlan(opts: {
  readonly localPort: number;
  readonly username: string;
  readonly hostname: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}): RemoteTunnelPlan {
  const parsed = parseSshConnection(opts.env.SSH_CONNECTION);
  const explicitJump = opts.env.ELANOUS_SSH_PROXY_JUMP?.trim() || null;
  const unresolvableLocalHostname = !opts.hostname.includes('.') || opts.hostname.endsWith('.local');

  // Prefer SSH_CONNECTION server IP when container/VM hostname is not externally resolvable
  const targetHost = parsed && unresolvableLocalHostname ? parsed.serverIp : opts.hostname;
  const proxyJump =
    explicitJump ??
    (parsed && isPrivateOrContainerIp(parsed.serverIp) && isPrivateOrContainerIp(parsed.clientIp)
      ? parsed.clientIp
      : null);

  const flags: string[] = [];
  if (proxyJump) flags.push(`-J ${proxyJump}`);
  if (parsed && parsed.serverPort !== 22) flags.push(`-p ${parsed.serverPort}`);
  const flagStr = flags.length > 0 ? `${flags.join(' ')} ` : '';
  const command = `ssh ${flagStr}-L ${opts.localPort}:localhost:${opts.localPort} ${opts.username}@${targetHost}`;

  const recommendTerminalSetup = Boolean(proxyJump || (parsed && unresolvableLocalHostname));
  const conciseHint = recommendTerminalSetup
    ? `원격 터널: ${command} (또는 터미널 셋업: eln setup --terminal)`
    : `원격 터널: ${command}`;

  return {
    command,
    targetHost,
    proxyJump,
    recommendTerminalSetup,
    conciseHint,
  };
}

/** Masks setup tokens in URLs (#t=..., ?token=..., ?setup_token=...) so plaintext tokens never print on screen. */
export function maskSetupTokenInUrl(url: string): string {
  return url
    .replace(/(#t=)[^&\s]+/g, '$1••••')
    .replace(/([?&](?:token|setup_token)=)[^&#\s]+/gi, '$1••••');
}

interface StoredSetupToken {
  readonly token: string;
  readonly expiresAtMs: number;
  used: boolean;
}

/** Short-lived single-use setup token store (never reusable, expires after ttlMs). */
export class OneTimeSetupTokenStore {
  readonly #tokens = new Map<string, StoredSetupToken>();

  issue(opts: { readonly ttlMs: number; readonly nowMs: number }): {
    readonly token: string;
    readonly masked: string;
    readonly expiresAtMs: number;
  } {
    if (!Number.isFinite(opts.ttlMs) || opts.ttlMs <= 0) {
      throw new Error('ttlMs must be positive');
    }
    const token = `stp_${randomBytes(18).toString('base64url')}`;
    const expiresAtMs = opts.nowMs + opts.ttlMs;
    this.#tokens.set(token, { token, expiresAtMs, used: false });
    return { token, masked: 'stp_••••', expiresAtMs };
  }

  consume(
    candidate: string,
    nowMs: number,
  ): { readonly ok: true } | { readonly ok: false; readonly reason: 'unknown' | 'already-used' | 'expired' } {
    for (const stored of this.#tokens.values()) {
      const a = Buffer.from(stored.token, 'utf8');
      const b = Buffer.from(candidate, 'utf8');
      if (a.length === b.length && timingSafeEqual(a, b)) {
        if (stored.used) return { ok: false, reason: 'already-used' };
        if (nowMs >= stored.expiresAtMs) return { ok: false, reason: 'expired' };
        stored.used = true;
        return { ok: true };
      }
    }
    return { ok: false, reason: 'unknown' };
  }
}
