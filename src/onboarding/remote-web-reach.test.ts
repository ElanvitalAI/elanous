// ZERO-SETUP-REMOTE-WEB-REACH (0.4.12):
// Verifies SSH_CONNECTION parsing, ProxyJump & reachable IP command synthesis for headless VMs/OrbStack,
// concise terminal-default recommendation, URL setup token masking, and single-use expiring setup tokens.

import { describe, expect, test } from 'bun:test';
import {
  buildRemoteTunnelPlan,
  maskSetupTokenInUrl,
  OneTimeSetupTokenStore,
  parseSshConnection,
} from './remote-web-reach.js';

describe('ZERO-SETUP-REMOTE-WEB-REACH (0.4.12): reachable SSH ProxyJump guidance & masked one-time setup tokens', () => {
  test('infers reachable server IP, ProxyJump, non-22 port, and terminal-default hint from SSH_CONNECTION', () => {
    expect(parseSshConnection('10.0.0.2 51234 10.0.0.15 2222')).toEqual({
      clientIp: '10.0.0.2',
      clientPort: 51234,
      serverIp: '10.0.0.15',
      serverPort: 2222,
    });

    // Headless OrbStack/VM behind jump host with unresolvable short hostname
    const plan = buildRemoteTunnelPlan({
      localPort: 31415,
      username: 'ubuntu',
      hostname: 'orb-dev',
      env: { SSH_CONNECTION: '10.0.0.2 51234 10.0.0.15 2222' },
    });
    expect(plan.command).toBe('ssh -J 10.0.0.2 -p 2222 -L 31415:localhost:31415 ubuntu@10.0.0.15');
    expect(plan.recommendTerminalSetup).toBe(true);
    expect(plan.conciseHint).toContain('eln setup --terminal');

    // Explicit ProxyJump override
    const explicit = buildRemoteTunnelPlan({
      localPort: 4321,
      username: 'operator',
      hostname: 'vm.internal.example',
      env: {
        SSH_CONNECTION: '198.51.100.10 50000 198.51.100.20 22',
        ELANOUS_SSH_PROXY_JUMP: 'bastion.example',
      },
    });
    expect(explicit.command).toBe('ssh -J bastion.example -L 4321:localhost:4321 operator@vm.internal.example');

    // Non-IP SSH_CONNECTION placeholder preserves direct hostname fallback
    const fallback = buildRemoteTunnelPlan({
      localPort: 4321,
      username: 'operator',
      hostname: 'host.example',
      env: { SSH_CONNECTION: 'remote' },
    });
    expect(fallback.command).toBe('ssh -L 4321:localhost:4321 operator@host.example');
    expect(fallback.recommendTerminalSetup).toBe(false);
  });

  test('masks plaintext setup tokens in URLs and enforces single-use short-lived token consumption', () => {
    expect(maskSetupTokenInUrl('http://localhost:31415/setup#t=secret12345')).toBe(
      'http://localhost:31415/setup#t=••••',
    );
    expect(maskSetupTokenInUrl('http://localhost:31415/setup?token=rawtok999&next=/chat')).toBe(
      'http://localhost:31415/setup?token=••••&next=/chat',
    );

    const store = new OneTimeSetupTokenStore();
    const t0 = Date.parse('2026-12-01T12:00:00Z');
    const issued = store.issue({ ttlMs: 300_000, nowMs: t0 });
    expect(issued.masked).toBe('stp_••••');
    expect(issued.masked).not.toContain(issued.token);

    // Single use succeeds once, second use is rejected
    expect(store.consume(issued.token, t0 + 10_000)).toEqual({ ok: true });
    expect(store.consume(issued.token, t0 + 11_000)).toEqual({ ok: false, reason: 'already-used' });

    // Expired token is rejected
    const expiring = store.issue({ ttlMs: 60_000, nowMs: t0 });
    expect(store.consume(expiring.token, t0 + 61_000)).toEqual({ ok: false, reason: 'expired' });
  });
});
