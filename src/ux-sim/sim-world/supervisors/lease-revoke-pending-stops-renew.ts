import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { issueStaticLease, renewAllowedStaticLeases, renewStaticLease, revokeStaticLeases, type StaticLeaseDeps } from '../../../secret/static-lease.js';
import { relayRows, runNode, type NodeDeps } from '../../../../graphs/loop-agents/guardian/nodes/codex-mirror.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LEASE-REVOKE-PENDING-STOPS-RENEW',
  title: 'Pending revocation stops renewal and alerts guardian after expiry',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'lease'); mkdirSync(root, { recursive: true });
    let now = Date.parse('2026-01-01T00:00:00Z');
    let reachable = true; let installs = 0;
    const deps: StaticLeaseDeps = {
      configDir: () => root, now: () => now, newLeaseId: () => 'sl_sim_1',
      readSourceValue: async () => 'synthetic-value', policy: () => ({ allowedHosts: ['sim-node'] }),
      spotHost: () => false, tailnetStatus: () => ({ BackendState: 'Running', Peer: { p: { HostName: 'sim-node', DNSName: 'sim-node.example.', TailscaleIPs: ['100.64.0.2'], Online: true } } }),
      ssh: (_dest, _script, input) => { if (JSON.parse(input).op === 'install') installs++; return { status: reachable ? 0 : 255 }; },
      log: () => {},
    };
    const issued = await issueStaticLease({ id: 'brain-relay', to: 'sim-node' }, deps);
    if (!issued.ok) return { ok: false, reason: 'issue failed', diff: JSON.stringify(issued) };
    reachable = false;
    const revoked = await revokeStaticLeases({ leaseId: 'sl_sim_1' }, deps);
    now += 13 * 3600000;
    const direct = await renewStaticLease({ id: 'brain-relay', to: 'sim-node', leaseId: 'sl_sim_1' }, deps);
    const before = await renewAllowedStaticLeases({ id: 'brain-relay' }, deps);
    now += 12 * 3600000;
    const after = await renewAllowedStaticLeases({ id: 'brain-relay' }, deps);
    const d: NodeDeps = { stateRoot: ctx.universeRoot, now: () => new Date(now), facts: () => { throw Error('unused'); }, schema: () => { throw Error('unused'); }, push: () => { throw Error('unused'); }, renewRelay: () => relayRows(JSON.stringify(after), '') };
    runNode('relay-renew', d);
    const verdict = runNode('relay-verify', d);
    const autopsy = runNode('autopsy', d);
    let rows: unknown[] = [];
    try { rows = readFileSync(join(ctx.universeRoot, 'loop-agents/guardian/autopsy.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x)); } catch { /* no event */ }
    const seen = { revoked, direct, before, after, installs, verdict, autopsy, rows };
    ctx.recorder.event('lease-pending', seen);
    const row = rows[0] as { cls?: string; detail?: string } | undefined;
    if (!Array.isArray(revoked) || revoked[0]?.result !== 'pending' || direct.ok || direct.reason !== 'revoked' || before.length !== 1 || before[0]?.ok !== false || before[0].reason !== 'transport-failed' || installs !== 1 || after.length !== 1 || after[0]?.ok !== false || after[0].reason !== 'revoke-pending' || verdict.outcome !== 'fail' || rows.length !== 1 || row?.cls !== 'relay-lease-not-renewed' || row.detail !== 'sim-node revoke-pending') return { ok: false, reason: 'pending revocation was not reported', diff: JSON.stringify(seen) };
    return { ok: true };
  },
}];
