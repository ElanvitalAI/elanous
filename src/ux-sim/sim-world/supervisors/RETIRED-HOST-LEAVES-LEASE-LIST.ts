import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { currentBackendId, setSecretAsync, useBackend } from '../../../nexus/config/secrets/index.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { issueStaticLease, readStaticLeaseRecords, renewAllowedStaticLeases, renewStaticLease, resolveStaticLeaseItem, STATIC_LEASE_POLICY_FILE, STATIC_LEASE_RENEW_FRACTION } from '../../../secret/static-lease.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, randomUUID()); mkdirSync(root, { recursive: true });
  const prevConfigDir = getElanousConfigDirOverride();
  const prevConfigDirSource = getElanousConfigDirOverrideSource();
  const prev = process.env.ELANOUS_SEAT_STATE;
  const prevPath = process.env.PATH;
  const previousBackend = currentBackendId();
  const host = `sim-${randomUUID()}`;
  const spotHostName = `sim-spot-${randomUUID()}`;
  const spotAliasFleetHost = `sim-spot-alias-${randomUUID()}`;
  const spotAliasRegHost = `sim-spot-reg-${randomUUID()}`;
  const interruptedHost = `sim-int-${randomUUID()}`;
  const id = 'brain-relay';
  const policyPath = join(root, STATIC_LEASE_POLICY_FILE);
  const ledgerPath = join(root, 'world.jsonl');
  let writes = 0; let now = Date.now();
  try {
    setElanousConfigDir(root);
    writeFileSync(policyPath, JSON.stringify({ items: { [id]: { allowedHosts: [host, interruptedHost] } } }), { mode: 0o600 });
    process.env.ELANOUS_SEAT_STATE = join(root, 'empty-seat');
    const item = resolveStaticLeaseItem(id);
    if ('refused' in item) return { ok: false, reason: 'fixture item unavailable', diff: JSON.stringify(item) };
    useBackend('file');
    await setSecretAsync(item.envName, 'synthetic');
    const deps = { now: () => now, ledgerPath,
      tailnetStatus: () => ({ Peer: {
        one: { HostName: host, DNSName: host, TailscaleIPs: ['100.64.0.1'] },
        two: { HostName: spotHostName, DNSName: spotHostName, TailscaleIPs: ['100.64.0.2'] },
        three: { HostName: interruptedHost, DNSName: interruptedHost, TailscaleIPs: ['100.64.0.3'] },
      } }),
      ssh: () => { writes++; return { status: 0 }; } };
    const issued = await issueStaticLease({ id, to: host }, deps);
    if (!issued.ok) return { ok: false, reason: 'issue failed', diff: JSON.stringify(issued) };
    const add = writeHost({ op: 'add', host, by: 'GUARDIAN', reason: 'simulation' }, { ledgerPath });
    const proposal = writeHost({ op: 'retire', host, by: randomUUID(), reason: 'simulation' }, { ledgerPath, leaseDeps: deps });
    const beforePolicy = JSON.parse(readFileSync(policyPath, 'utf8')) as { items: Record<string, { allowedHosts: string[] }> };
    if (proposal.result !== 'proposed' || !beforePolicy.items[id]?.allowedHosts.includes(host) || readStaticLeaseRecords(root).some(r => r.revokedAt || r.revokePending)) return { ok: false, reason: 'unauthorized retirement changed access', diff: JSON.stringify({ proposal, beforePolicy }) };
    const retired = writeHost({ op: 'retire', host, by: 'GUARDIAN', reason: 'simulation' }, { ledgerPath, leaseDeps: deps });
    now = Date.parse(issued.record.expiresAt) - issued.record.ttlMs * (1 - STATIC_LEASE_RENEW_FRACTION);
    const before = writes;
    const renewal = await renewAllowedStaticLeases({ id }, deps);
    const policy = JSON.parse(readFileSync(policyPath, 'utf8')) as { items: Record<string, { allowedHosts: string[] }> };
    const records = readStaticLeaseRecords(root);
    const evidence = { add: add.result, retired: retired.result, hosts: policy.items[id]?.allowedHosts, renewals: writes - before, renewal, records };
    if (add.result !== 'applied' || retired.result !== 'applied' || policy.items[id]?.allowedHosts.includes(host) || writes !== before || !records.some(r => r.target === host && (r.revokedAt || r.revokePending))) return { ok: false, reason: 'retirement did not remove and revoke the lease', diff: JSON.stringify(evidence) };

    // Interruption right after policy save still leaves existing leases discoverable and revoked on restart.
    const intIssued = await issueStaticLease({ id, to: interruptedHost }, deps);
    if (!intIssued.ok) return { ok: false, reason: 'interruption fixture issue failed', diff: JSON.stringify(intIssued) };
    writeHost({ op: 'add', host: interruptedHost, by: 'GUARDIAN', reason: 'simulation' }, { ledgerPath });
    let threw = false;
    try {
      writeHost({ op: 'retire', host: interruptedHost, by: 'GUARDIAN', reason: 'simulation' }, {
        ledgerPath,
        leaseDeps: { ...deps, onPolicySaved: () => { throw new Error('interrupted after policy save'); } },
      });
    } catch { threw = true; }
    await renewAllowedStaticLeases({ id }, deps);
    const intRecords = readStaticLeaseRecords(root).filter(r => r.target === interruptedHost);
    if (!threw || intRecords.length === 0 || intRecords.some(r => !r.revokedAt)) {
      return { ok: false, reason: 'interrupted retirement did not revoke all leases after restart', diff: JSON.stringify({ threw, intRecords }) };
    }

    // A retired spot host is refused brain-relay issuance and renewal even when fleet still classifies it as spot.
    const spotDeps = { ...deps, spotHost: (h: string) => h === spotHostName, spotKey: () => ({ backends: ['openai'], ttlMs: 3600_000 }) };
    const spotIssued = await issueStaticLease({ id, to: spotHostName }, spotDeps);
    if (!spotIssued.ok) return { ok: false, reason: 'spot fixture issue failed', diff: JSON.stringify(spotIssued) };
    writeHost({ op: 'add', host: spotHostName, by: 'GUARDIAN', reason: 'simulation' }, { ledgerPath });
    writeHost({ op: 'retire', host: spotHostName, by: 'GUARDIAN', reason: 'simulation' }, { ledgerPath, leaseDeps: spotDeps });
    const spotReissued = await issueStaticLease({ id, to: spotHostName }, spotDeps);
    now = Date.parse(spotIssued.record.expiresAt) - spotIssued.record.ttlMs * (1 - STATIC_LEASE_RENEW_FRACTION);
    const spotRenewed = await renewStaticLease({ id, to: spotHostName, leaseId: spotIssued.record.leaseId }, spotDeps);
    if (spotReissued.ok || spotRenewed.ok) {
      return { ok: false, reason: 'retired spot host still received brain-relay lease', diff: JSON.stringify({ spotReissued, spotRenewed }) };
    }

    // Default callers (without deps.tailnetStatus / deps.spotHost) must also resolve tailnet MagicDNS aliases to retired registry names.
    const seatDir = join(root, 'seat-alias');
    const fleetDir = join(seatDir, 'RES', 'graph-state', 'spot-workers');
    const binDir = join(root, 'bin');
    mkdirSync(fleetDir, { recursive: true });
    mkdirSync(binDir, { recursive: true });
    const spotAliasIp = '100.64.0.4';
    writeFileSync(join(fleetDir, 'fleet.json'), JSON.stringify({ workers: [{ host: spotAliasFleetHost, market: 'spot', tailnetIp: spotAliasIp }] }));
    const tailscaleBin = join(binDir, 'tailscale');
    writeFileSync(tailscaleBin, `#!/bin/sh\necho '${JSON.stringify({
      BackendState: 'Running',
      Peer: { alias: { HostName: spotAliasRegHost, DNSName: `${spotAliasFleetHost}.tailnet.ts.net.`, TailscaleIPs: [spotAliasIp], Online: true } },
    })}'\n`);
    chmodSync(tailscaleBin, 0o755);
    process.env.ELANOUS_SEAT_STATE = seatDir;
    process.env.PATH = `${binDir}:${prevPath ?? ''}`;
    const defaultAliasDeps = { now: () => now, ledgerPath, spotKey: () => ({ backends: ['openai'], ttlMs: 3600_000 }), ssh: () => { writes++; return { status: 0 }; } };
    const aliasBeforeRetire = await issueStaticLease({ id, to: spotAliasFleetHost }, defaultAliasDeps);
    if (!aliasBeforeRetire.ok) {
      return { ok: false, reason: 'spot alias fixture issue before retire failed', diff: JSON.stringify(aliasBeforeRetire) };
    }
    writeHost({ op: 'add', host: spotAliasRegHost, by: 'GUARDIAN', reason: 'simulation' }, { ledgerPath });
    writeHost({ op: 'retire', host: spotAliasRegHost, by: 'GUARDIAN', reason: 'simulation' }, { ledgerPath, leaseDeps: defaultAliasDeps });
    const aliasReissued = await issueStaticLease({ id, to: spotAliasFleetHost }, defaultAliasDeps);
    const aliasReissuedFqdn = await issueStaticLease({ id, to: `${spotAliasFleetHost}.tailnet.ts.net` }, defaultAliasDeps);
    now = Date.parse(aliasBeforeRetire.record.expiresAt) - aliasBeforeRetire.record.ttlMs * (1 - STATIC_LEASE_RENEW_FRACTION);
    const aliasRenewed = await renewStaticLease({ id, to: spotAliasFleetHost, leaseId: aliasBeforeRetire.record.leaseId }, defaultAliasDeps);
    if (aliasReissued.ok || aliasReissuedFqdn.ok || aliasRenewed.ok) {
      return { ok: false, reason: 'retired spot host bypassed retirement check via MagicDNS alias on default path', diff: JSON.stringify({ aliasReissued, aliasReissuedFqdn, aliasRenewed }) };
    }

    ctx.recorder.event('retired-lease', evidence);
    return { ok: true };
  } finally {
    useBackend(previousBackend);
    if (prevPath === undefined) delete process.env.PATH; else process.env.PATH = prevPath;
    if (prev === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = prev;
    if (prevConfigDir === undefined) resetElanousConfigDir();
    else setElanousConfigDir(prevConfigDir, prevConfigDirSource);
  }
}
export const simWorldScenarios: SimWorldScenario[] = [{ id: 'RETIRED-HOST-LEAVES-LEASE-LIST', title: 'Retirement removes lease permission and revokes existing leases', run }];
