import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  issueStaticLease, REMOTE_STATIC_LEASE_COMMAND, revokeStaticLeases, type StaticLeaseDeps,
} from '../../../secret/static-lease.js';
import type { SimWorldScenario } from '../types.js';

const { fixture } = Bun.YAML.parse(readFileSync(new URL(
  '../../worlds/packs/supervisors/SECRET-LEASE-WINDOWS-TARGET.yaml', import.meta.url,
), 'utf8')) as {
  fixture: {
    host: string; dnsName: string; linuxHost: string; linuxDnsName: string; deniedHost: string; ttlMs: number;
    guest: { distribution: string; user: string; bun: string };
  };
};

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'SECRET-LEASE-WINDOWS-TARGET',
  title: 'Issue and revoke a WSL lease while preserving POSIX and denied-host routing',
  async run({ universeRoot, recorder, seed }) {
    const { host, dnsName, linuxHost, linuxDnsName, deniedHost, guest, ttlMs } = fixture;
    const id = 'openrouter';
    writeFileSync(join(universeRoot, 'secret-lease-policy.json'), JSON.stringify({
      items: { [id]: { allowedHosts: [host, linuxHost] } },
    }), { mode: 0o600 });
    writeFileSync(join(universeRoot, 'secret-lease-policy.yaml'), Bun.YAML.stringify({
      wslHosts: { [host]: guest },
    }), { mode: 0o600 });

    const value = `synthetic-static-lease-${seed}`;
    const prefix = `wsl.exe --distribution ${guest.distribution} --user ${guest.user} --exec ${guest.bun} `;
    const calls: string[] = [];
    const now = Date.UTC(2026, 0, 1);
    const deps: StaticLeaseDeps = {
      configDir: () => universeRoot,
      now: () => now,
      spotHost: () => false,
      tailnetStatus: () => ({
        Peer: {
          windows: { HostName: host, DNSName: dnsName, PublicKey: 'synthetic-windows-node' },
          linux: { HostName: linuxHost, DNSName: linuxDnsName },
        },
      }),
      readSourceValue: async () => value,
      ssh: (dest, command, stdin) => {
        const { op, value: payloadValue } = JSON.parse(stdin);
        const wsl = dest === dnsName && command.startsWith(prefix);
        const posix = dest === linuxDnsName && command === REMOTE_STATIC_LEASE_COMMAND;
        if ((!wsl && !posix) || command.includes(value) || (op === 'install' ? payloadValue !== value : payloadValue !== undefined)) {
          return { status: 1 };
        }
        calls.push(`${wsl ? 'wsl' : 'posix'}:${op}`);
        return { status: 0 };
      },
      log: (_category, event, fields) => recorder.event(event, fields),
    };

    const windows = await issueStaticLease({ id, to: host, ttlMs }, deps);
    if (!windows.ok || Date.parse(windows.record.expiresAt) !== now + ttlMs) {
      return { ok: false, diff: 'Windows lease did not issue with the configured TTL' };
    }
    const revoked = await revokeStaticLeases({ leaseId: windows.record.leaseId }, deps);
    const linux = await issueStaticLease({ id, to: linuxHost, ttlMs }, deps);
    const denied = await issueStaticLease({ id, to: deniedHost, ttlMs }, deps);
    if (!Array.isArray(revoked) || revoked[0]?.result !== 'removed' || !linux.ok ||
        denied.ok || denied.reason !== 'not-allowlisted' || calls.join(',') !== 'wsl:install,wsl:revoke,posix:install') {
      return { ok: false, diff: 'WSL revocation or existing host routing differed from the contract' };
    }
    recorder.event('static-lease.windows-route', { calls, denied: denied.reason });
    return { ok: true };
  },
}];
