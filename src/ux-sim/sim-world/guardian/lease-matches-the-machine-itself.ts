// A replacement machine inherits the retired machine's network name, not its register identity.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { issueStaticLease, renewStaticLease, STATIC_LEASE_RENEW_FRACTION } from '../../../secret/static-lease.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LEASE-MATCHES-THE-MACHINE-ITSELF',
  title: 'The lease follows the machine, not its inherited network name',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'lease-identity');
    mkdirSync(root, { recursive: true });
    const ledgerPath = join(root, 'world.jsonl');
    recordWorldEvents([
      { event: 'world-actor', at: '2026-01-01T00:00:00.000Z', by: 'GUARDIAN', actor: { id: 'host:old-machine', kind: 'host', host: 'old-machine', mode: 'owner', registered: true, meta: { registryState: 'retired' } } },
      { event: 'world-actor', at: '2026-01-01T00:00:00.000Z', by: 'GUARDIAN', actor: { id: 'host:new-machine', kind: 'host', host: 'new-machine', mode: 'owner', registered: true } },
    ], ledgerPath);
    let now = Date.now(); const destinations: string[] = [];
    let peers: Record<string, unknown> = {
      replacement: { HostName: 'new-machine', DNSName: 'old-machine.tailnet.test', TailscaleIPs: ['100.64.0.1'], Online: true },
      retired: { HostName: 'old-machine', DNSName: 'retired-alias.tailnet.test', TailscaleIPs: ['100.64.0.2'], Online: false },
      collision: { HostName: 'unrelated-machine', DNSName: 'new-machine.tailnet.test', TailscaleIPs: ['100.64.0.3'], Online: true },
    };
    const deps = {
      configDir: () => root, ledgerPath, now: () => now, policy: () => ({ allowedHosts: ['new-machine', 'old-machine', 'retired-alias', '100.64.0.2'] }),
      spotHost: () => false, readSourceValue: async () => 'synthetic', log: () => {},
      tailnetStatus: () => ({ Peer: peers }),
      ssh: (_dest: string, _script: string, _stdin: string, _timeout: number, peer?: { address: string }) => { destinations.push(peer?.address ?? ''); return { status: 0 }; },
    };
    const issued = await issueStaticLease({ id: 'brain-relay', to: 'new-machine' }, deps);
    assert.equal(issued.ok, true, `C1 issue: ${JSON.stringify(issued)}`);
    if (!issued.ok) throw new Error('C1 issue refused');
    now = Date.parse(issued.record.expiresAt) - issued.record.ttlMs * (1 - STATIC_LEASE_RENEW_FRACTION);
    const renewed = await renewStaticLease({ id: 'brain-relay', to: 'new-machine', leaseId: issued.record.leaseId }, deps);
    assert.equal(renewed.ok, true, `C1 renewal: ${JSON.stringify(renewed)}`);
    if (!renewed.ok) throw new Error('C1 renewal refused');
    assert.ok(Date.parse(renewed.record.expiresAt) > Date.parse(issued.record.expiresAt), 'C1 expiry advances');
    assert.deepEqual(destinations, ['100.64.0.1', '100.64.0.1'], 'C1 issuance and renewal reach the same machine, not a DNS namesake');
    for (const to of ['old-machine', 'retired-alias', '100.64.0.2']) {
      const denied = await issueStaticLease({ id: 'brain-relay', to }, deps);
      assert.equal(denied.ok, false, `E1 retired target ${to}`);
      if (!denied.ok) assert.equal(denied.reason, 'not-allowlisted');
    }
    peers = { replacement: { DNSName: 'new-machine.tailnet.test', TailscaleIPs: ['100.64.0.1'] } };
    const unknown = await issueStaticLease({ id: 'brain-relay', to: 'new-machine' }, deps);
    assert.equal(unknown.ok, false, 'E2 missing machine identity must refuse');
    const interruptedRenewal = await renewStaticLease({ id: 'brain-relay', to: 'new-machine', leaseId: issued.record.leaseId }, deps);
    assert.equal(interruptedRenewal.ok, false, 'E2 renewal refuses missing identity');
    peers = { replacement: { HostName: 'new-machine', DNSName: 'old-machine.tailnet.test', TailscaleIPs: ['100.64.0.1'] } };
    const retry = await renewStaticLease({ id: 'brain-relay', to: 'new-machine', leaseId: issued.record.leaseId }, deps);
    assert.equal(retry.ok, true, 'renewal resumes after identity becomes readable');
    recordWorldEvents([{ event: 'world-actor', at: '2026-01-01T00:00:01.000Z', by: 'GUARDIAN', actor: { id: 'vm:new-machine', kind: 'vm', host: 'new-machine', mode: 'owner', registered: true } }], ledgerPath);
    peers = { replacement: { HostName: 'new-machine', DNSName: 'new-machine.tailnet.test', TailscaleIPs: ['100.64.0.1'] } };
    const duplicate = await issueStaticLease({ id: 'brain-relay', to: 'new-machine' }, deps);
    assert.equal(duplicate.ok, false, 'E2 duplicate rows must refuse');
    if (!duplicate.ok) assert.equal(duplicate.detail, 'Ambiguous host registry rows: host:new-machine, vm:new-machine');
    assert.equal(destinations.length, 2, 'refusals and a fresh renewal do not install');
    // A rented server has no Tailscale: no row names it, or this host has none to ask. Its register row alone says whether it is retired: an active one passes
    // that question and hears about the road to it, never that its register row could not be read; a retired one is refused as retired.
    recordWorldEvents(['rented-machine', 'rented-old'].map(host => ({ event: 'world-actor' as const, at: '2026-01-01T00:00:00.000Z', by: 'GUARDIAN', actor: { id: `host:${host}`, kind: 'host' as const, host, mode: 'owner' as const, registered: true, ...(host === 'rented-old' ? { meta: { registryState: 'retired' } } : {}) } })), ledgerPath);
    const rented: Record<string, string> = {};
    for (const [road, tailnetStatus] of [['no row', () => ({ Peer: peers })], ['not running', () => ({ BackendState: 'Stopped' })], ['not there', () => null]] as const) {
      for (const to of ['rented-machine', 'rented-old']) {
        const answer = await issueStaticLease({ id: 'brain-relay', to }, { ...deps, tailnetStatus, policy: () => ({ allowedHosts: ['rented-machine', 'rented-old'] }) });
        rented[`${road} ${to}`] = answer.ok ? 'issued' : `${answer.reason}: ${answer.detail}`;
      }
    }
    for (const [road, answer] of Object.entries(rented)) {
      assert.match(answer, road.endsWith('rented-old') ? /^not-allowlisted: .*폐기/ : road.startsWith('no row') ? /^not-tailnet: / : /^tailnet-unmeasured: /, `${road}: ${answer}`);
    }
    // Two peers under one HostName: the one that is up is the machine; two that are up are nobody's proof.
    recordWorldEvents([{ event: 'world-actor', at: '2026-01-01T00:00:00.000Z', by: 'GUARDIAN', actor: { id: 'host:replaced', kind: 'host', host: 'replaced', mode: 'owner', registered: true } }], ledgerPath);
    for (const [Online, ok] of [[false, true], [true, false]] as const) {
      const answer = await issueStaticLease({ id: 'brain-relay', to: 'replaced' }, { ...deps, policy: () => ({ allowedHosts: ['replaced'] }), tailnetStatus: () => ({ Peer: {
        left: { HostName: 'replaced', DNSName: 'replaced.tailnet.test', TailscaleIPs: ['100.64.0.8'], Online }, now: { HostName: 'replaced', DNSName: 'replaced-1.tailnet.test', TailscaleIPs: ['100.64.0.9'], Online: true } } }) });
      assert.equal(answer.ok, ok, `old node up=${Online}: ${JSON.stringify(answer)}`);
    }
    ctx.recorder.event('lease.machine-identity', { issued: true, renewed: true, retiredRefused: true, rented });
    return { ok: true };
  },
}];
