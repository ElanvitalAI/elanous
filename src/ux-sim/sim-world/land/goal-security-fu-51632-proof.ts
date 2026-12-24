// Synthetic replay of #51632's retirement path; the separate scored finding was not available locally.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { issueStaticLease, readStaticLeaseRecords, renewStaticLease, STATIC_LEASE_POLICY_FILE } from '../../../secret/static-lease.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SECURITY-FU-51632-PROOF',
  title: 'Replay host retirement and secret lease cleanup',
  async run(ctx) {
    const root = join(ctx.universeRoot, randomUUID());
    mkdirSync(root, { recursive: true });
    const host = `sim-${randomUUID()}`;
    const other = `sim-${randomUUID()}`;
    const policy = join(root, STATIC_LEASE_POLICY_FILE);
    const ledgerPath = join(root, 'world.jsonl');
    writeFileSync(policy, JSON.stringify({ items: { 'brain-relay': { allowedHosts: [host, other] } } }), { mode: 0o600 });
    const deps = { configDir: () => root, ledgerPath, readSourceValue: async () => 'synthetic', spotHost: () => false,
      tailnetStatus: () => ({ Peer: { one: { HostName: host, DNSName: host }, two: { HostName: other, DNSName: other } } }),
      ssh: () => ({ status: 0 }), log: () => {} };
    const issued = await issueStaticLease({ id: 'brain-relay', to: host }, deps);
    if (!issued.ok) return simWorldFailure('synthetic issuance failed');
    const added = writeHost({ op: 'add', host, by: 'GUARDIAN', reason: 'simulation' }, { ledgerPath });
    const retired = writeHost({ op: 'retire', host, by: 'GUARDIAN', reason: 'simulation' }, { ledgerPath, leaseDeps: deps });
    const records = readStaticLeaseRecords(root);
    const renewed = await renewStaticLease({ id: 'brain-relay', to: host, leaseId: issued.record.leaseId }, deps);
    if (added.result !== 'applied' || retired.result !== 'applied' || records.length !== 1 || !records[0]?.revokedAt || renewed.ok !== false) {
      return simWorldFailure('retired host lease was not revoked and refused');
    }
    const allowed = (JSON.parse(readFileSync(policy, 'utf8')) as { items: Record<string, { allowedHosts: string[] }> }).items['brain-relay']?.allowedHosts;
    const otherLease = await issueStaticLease({ id: 'brain-relay', to: other }, deps);
    if (JSON.stringify(allowed) !== JSON.stringify([other]) || otherLease.ok !== true) {
      return simWorldFailure('unrelated allowed host lost lease access');
    }
    ctx.recorder.event('retirement-replay', { added: added.result, retired: retired.result, renewal: renewed.ok, other: otherLease.ok });
    return { ok: true };
  },
}];
