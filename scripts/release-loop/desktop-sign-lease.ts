import { isIPv4 } from 'node:net';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { VmLease } from '../../src/res-graphs/vm-lease.js';
import type { WinSignCommandRunner } from './desktop-win-sign-node.js';

export const leasePolicy = parse(readFileSync(new URL('../../graphs/policies/release-win-sign-lease.yaml', import.meta.url), 'utf8')) as {
  connect_attempts: number; connect_timeout_sec: number;
  provider: string; os: string; ttl: string; setup_timeout_ms: number; ssh_port: number; ssh_priority: number;
  installer: string; work_prefix: string; identity: string; known_hosts: string; setup: string;
};

// Own exactly the row returned by --no-apply. A guardian tick can also move unrelated leases.
export async function withSigningLease<T>(run: WinSignCommandRunner, eln: string, scratch: string,
  sign: (host: string, transport: WinSignCommandRunner) => Promise<T>,
  refuse: (reason: string, detail: string) => Promise<T>): Promise<T> {
  const p = leasePolicy;
  const command = (bin: string, args: string[]) => {
    const result = run(bin, args, undefined, p.setup_timeout_ms);
    if (result.status !== 0) throw new Error('lease command failed');
    return result.stdout;
  };
  const lease = (...args: string[]) => command(eln, ['res', 'lease', ...args]);
  let id: string;
  let response: string | undefined;
  try {
    response = lease('request', '--provider', p.provider, '--os', p.os, '--ttl', p.ttl,
      '--reason', 'desktop-win-sign', '--no-apply', '--json');
    const request = JSON.parse(response);
    if (!request.ok || !/^V\d+[a-z]?$/.test(request.lease?.id)) throw new Error();
    id = request.lease.id;
  } catch {
    return refuse(response === undefined ? 'no-healthy-signing-host' : 'lease-request-failed', 'check res lease request and provider capacity');
  }
  let phase = 'activation';
  try {
    // A busy guardian or an unrelated failed lease can make tick exit nonzero. Read our own row.
    run(eln, ['res', 'lease', 'vm-tick', '--json'], undefined, p.setup_timeout_ms);
    const row = (JSON.parse(lease('list', '--json')).vms as VmLease[]).find(l => l.id === id);
    const ip = row?.resources.ip;
    if (!row || row.state !== 'active' || row.stopRequestedAt || row.adopted || row.provider !== p.provider ||
        row.os !== p.os || row.reason !== 'desktop-win-sign' || !ip || !isIPv4(ip) || !row.resources.vm ||
        !row.resources.nsg || !row.adminSources.length || !/^[\w-]+$/.test(row.adminUser)) throw new Error();
    phase = 'setup';
    const key = join(scratch, p.identity);
    command('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]);
    const pub = readFileSync(key + '.pub', 'utf8').match(/^ssh-ed25519 [A-Za-z0-9+/=]+/)?.[0];
    if (!pub) throw new Error();
    const scope = ['--subscription', row.subscription, '-g', row.resourceGroup];
    const script = p.setup.replace('{publicKey}', pub).replace('{port}', String(p.ssh_port));
    const output = command('az', ['vm', 'run-command', 'invoke', ...scope, '-n', row.resources.vm,
      '--command-id', 'RunPowerShellScript', '--scripts', script, '--query', 'value[].message', '-o', 'tsv']);
    const hostKey = output.match(/SIGN_READY (ssh-ed25519 [A-Za-z0-9+/=]+)/)?.[1];
    if (!hostKey) throw new Error();
    const known = join(scratch, p.known_hosts);
    writeFileSync(known, ip + ' ' + hostKey + '\n', { mode: 0o600 });
    // Windows leases normally expose only RDP. Restrict SSH to the same guardian-approved admin sources.
    command('az', ['network', 'nsg', 'rule', 'create', ...scope, '--nsg-name', row.resources.nsg,
      '-n', 'sign-ssh', '--priority', String(p.ssh_priority), '--direction', 'Inbound', '--access', 'Allow',
      '--protocol', 'Tcp', '--source-address-prefixes', ...row.adminSources, '--destination-port-ranges', String(p.ssh_port)]);
    const options = ['-i', key, '-o', 'HostKeyAlgorithms=ssh-ed25519', '-o', 'IdentitiesOnly=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'UserKnownHostsFile="' + known + '"'];
    const host = row.adminUser + '@' + ip;
    phase = 'connect';
    command('ssh', [...options, '-o', 'BatchMode=yes', '-o', 'ConnectionAttempts=' + p.connect_attempts,
      '-o', 'ConnectTimeout=' + p.connect_timeout_sec, host, 'pwsh', '-NoProfile', '-NonInteractive',
      '-Command', 'Get-Command bun,node -ErrorAction Stop']);
    phase = 'sign';
    return await sign(host, (bin, args, ...rest) => {
      // SFTP treats backslashes as glob escapes. Keep the drive prefix on the Windows endpoint.
      const paths = bin === 'scp' ? args.map(a => a.startsWith(host + ':') ? a.replaceAll('\\', '/') : a) : args;
      return run(bin, bin === 'ssh' || bin === 'scp' ? [...options, ...paths] : args, ...rest);
    });
  } catch {
    return refuse('lease-' + phase + '-failed', 'check res lease ' + id);
  } finally {
    try {
      lease('stop', id);
      const rows = JSON.parse(lease('list', '--all', '--json')).vms as VmLease[];
      if (!rows.some(row => row.id === id && row.state === 'stopped')) throw new Error();
    } catch { throw new Error('Windows signing lease stop failed: ' + id + ' (guardian TTL cleanup pending)'); }
  }
}
