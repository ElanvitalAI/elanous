// Review of #52383's secret-class change: spotLeaseFresh reads value-free ledger metadata
// and only skips a renewal; issuance and renewal retain their existing authorization checks.
// A revoked, pending, expired, missing or differently scoped key cannot be called fresh.
// This reviews this particular path only; the source score did not identify a specific finding.
import { join } from 'node:path';
import { issueStaticLease, renewStaticLease, revokeStaticLeases, spotLeaseFresh, readStaticLeaseRecords, type StaticLeaseDeps } from '../../../secret/static-lease.js';
import { spotKeyOf } from '../../../llm/brain-relay/spot-key.js';
import type { SpotFleet } from '../../../res-graphs/spot-workers.js';
import type { RelayPolicy } from '../../../llm/brain-relay/policy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SECURITY-FU-52383-PROOF',
  title: 'Spot relay freshness respects lease state without changing ordinary renewal',
  async run(ctx) {
    let now = Date.parse('2026-12-23T00:00:00.000Z');
    let sequence = 0;
    const calls: string[] = [];
    let bearer = '';
    const deps: StaticLeaseDeps = {
      configDir: () => join(ctx.universeRoot, 'issuer'), now: () => now,
      newLeaseId: () => `synthetic_${++sequence}`,
      spotKey: () => ({ backends: ['agy'], ttlMs: 3_600_000 }),
      spotHost: host => host === 'spot-a' || host === 'spot-b', retiredHost: () => false,
      policy: () => ({ allowedHosts: ['desk-a'] }), readSourceValue: async () => 'synthetic-key',
      tailnetStatus: () => ({ BackendState: 'Running', Self: { HostName: 'hq' }, Peer: Object.fromEntries(
        ['spot-a', 'spot-b', 'desk-a'].map((host, i) => [`nodekey:${i}`, { HostName: host, DNSName: `${host}.example.test.`, TailscaleIPs: [`100.64.0.${i + 2}`], Online: true }])) }),
      ssh: (_dest, _script, stdin) => { const payload = JSON.parse(stdin); calls.push(payload.op); if (payload.op === 'install' && payload.cacheName === 'elanous_brain_relay_token') bearer = payload.value; return { status: 0 }; },
      log: () => {},
    };
    const issued = await issueStaticLease({ id: 'brain-relay', to: 'spot-a' }, deps);
    if (!issued.ok) return { ok: false, diff: `spot issuance refused: ${issued.reason}` };
    const policy: Pick<RelayPolicy, 'spotKey'> = { spotKey: { backends: ['agy'], ttlMs: 3_600_000, notice: { maxBytes: 1024, perMin: 1, askMs: 100, adviceMs: 100 } } };
    const fleet = { workers: [{ host: 'spot-a', market: 'spot', state: 'ready', tailnetIp: '100.64.0.2' }] } as Pick<SpotFleet, 'workers'>;
    const auth = (peer: string) => spotKeyOf(bearer, peer, policy, readStaticLeaseRecords(join(ctx.universeRoot, 'issuer')), fleet, now)?.backends ?? null;
    const authBefore = auth('100.64.0.2');
    const authWrongPeer = auth('100.64.0.3');
    const fresh = await spotLeaseFresh('brain-relay', 'spot-a', deps);
    const otherHost = await spotLeaseFresh('brain-relay', 'spot-b', deps);
    const otherItem = await spotLeaseFresh('zai', 'spot-a', deps);
    now += 1_800_000;
    const half = await spotLeaseFresh('brain-relay', 'spot-a', deps);
    now += 1_800_000;
    const expired = await spotLeaseFresh('brain-relay', 'spot-a', deps);
    now -= 3_600_000;
    await revokeStaticLeases({ leaseId: issued.record.leaseId }, deps);
    const revoked = await spotLeaseFresh('brain-relay', 'spot-a', deps);
    const authRevoked = auth('100.64.0.2');
    const ordinary = await issueStaticLease({ id: 'zai', to: 'desk-a' }, deps);
    const ordinaryRenew = await renewStaticLease({ id: 'zai', to: 'desk-a' }, deps);
    const got = { authBefore, authWrongPeer, authRevoked, fresh, otherHost, otherItem, half, expired, revoked,
      ordinaryIssued: ordinary.ok && ordinary.action, ordinaryRenewed: ordinaryRenew.ok && ordinaryRenew.action,
      operations: calls };
    const want = { authBefore: ['agy'], authWrongPeer: null, authRevoked: null, fresh: true, otherHost: false, otherItem: false, half: false, expired: false, revoked: false,
      ordinaryIssued: 'issued', ordinaryRenewed: 'fresh', operations: ['install', 'revoke', 'install'] };
    ctx.recorder.event('lease-review', got);
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'lease review mismatch', diff: JSON.stringify({ got, want }) };
  },
}];
