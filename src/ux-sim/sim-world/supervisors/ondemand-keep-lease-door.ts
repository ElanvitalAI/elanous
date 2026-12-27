// ONDEMAND-KEEP-LEASE-DOOR (12-19 · aws2 / ONDEMAND-VM-1 intake) — the scene. The real keepLease (the `eln res lease keep` door),
// the real vm-roster judge and the real guardian spot tick's daily on-demand review over a universe lease root and world ledger:
// C1 one call → a keep: lease (no rail permit · no burst-host row) ⊕ world meta.justification on the host's vm actor →
//    vm-roster judges the idle VM «keep» and the daily review says keep.
// C2 the lease expires → vm-roster's decision is stop (its cloud-vm stop actuator · not a delete) · the review date passes →
//    drain-proposal.
// E1 refusals write nothing: missing measured spot-unfit reason · review date today · --until in the past · another live lease.
// E2 a second keep extends the same lease (one lease row, new end).
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { burstHostsPath, loadLeases, saveLeases } from '../../../res-graphs/burst.js';
import { keepLease } from '../../../res-graphs/keep-lease.js';
import { liveDeps, runSpotNode } from '../../../res-graphs/spot-workers.js';
import { judgeRoster, loadVmRosterPolicy, type VmRow } from '../../../res-graphs/vm-roster.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONDEMAND-KEEP-LEASE-DOOR',
  title: 'one keep door records a keep: lease and the on-demand justification — roster keeps then stops, the daily review keeps then proposes drain',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const ledger = resourceLedgerPath(stateRoot);
    const leaseRoot = join(stateRoot, 'res'); mkdirSync(leaseRoot, { recursive: true });
    const pol = loadVmRosterPolicy();
    let now = new Date('2026-12-19T03:00:00Z');   // 12:00 KST
    recordWorldEvents([{ event: 'world-actor', at: now.toISOString(), by: 'RES',
      actor: { id: 'vm:aws2', host: 'aws2', kind: 'vm', mode: 'owner', registered: true, meta: { kpi: 'ONDEMAND-VM-1', paid: true } } }], ledger);
    const base = { host: 'aws2', until: '2026-12-26T03:00:00Z', reason: 'ONDEMAND-VM-1 land shard', requester: 'GUARDIAN',
      workKind: 'landing', spotUnfitReason: 'measured 12-18: 3 spot reclaims in 6h broke the land train shard', reviewDate: '2026-12-22' };
    const refusals: string[] = [];
    const refuse = (patch: Partial<typeof base>) => { try { keepLease(leaseRoot, ledger, { ...base, ...patch }, now); refusals.push('accepted'); } catch (e) { refusals.push(String((e as Error).message).replace(/^keep refused: /u, '').split(' ')[0]!); } };
    refuse({ spotUnfitReason: '  ' }); refuse({ reviewDate: '2026-12-19' }); refuse({ until: '2026-12-18T00:00:00Z' });
    const leasesBefore = loadLeases(leaseRoot).length;
    // C1
    const kept = keepLease(leaseRoot, ledger, base, now);
    const vm = (busy: boolean): VmRow => ({ host: 'aws2', provider: 'aws', name: 'aws2', status: 'running', type: 'c7i.4xlarge', inMap: true, protect: false, hourlyUsd: 0.7, busy, jobBusy: busy });
    const judge = (at: Date) => judgeRoster([vm(false)], loadLeases(leaseRoot), {}, pol, at).map(d => `${d.act}:${d.kind}`);
    const keepNow = judge(now);
    // E2
    const again = keepLease(leaseRoot, ledger, { ...base, until: '2026-12-27T03:00:00Z' }, new Date(now.getTime() + 60_000));
    const leaseRows = loadLeases(leaseRoot).filter(l => l.host === 'aws2').length;
    // C2 — expiry
    const expired = judge(new Date('2026-12-27T04:00:00Z'));
    // E1 — another live lease on a second host refuses
    saveLeases(leaseRoot, [...loadLeases(leaseRoot), { id: 'L-aws3-x', host: 'aws3', ttlMin: 240, budgetUsd: null, reason: 'reserved work', requester: 'loop:guardian', state: 'active',
      requestedAt: now.toISOString(), startedAt: now.toISOString(), endsAt: '2026-12-19T07:00:00Z', adopted: true }]);
    refuse({ host: 'aws3' });
    // the daily review (the guardian spot tick)
    const graph = readGraphFile('graphs/triggers/guardian-spot-workers.yaml');
    const recipe: string = graph.nodes.find((n: { node_id: string }) => n.node_id === graph.entry_node).recipe;
    const deps = liveDeps({ input: { vars: { stateRoot, seatState: join(stateRoot, 'seats') } } });
    const unexpected = (): never => { throw new Error('a daily review called an actuator'); };
    Object.assign(deps, { now, spot: unexpected, res: unexpected, spotAsync: unexpected, resAsync: unexpected, reserveHost: unexpected, stopOnDemand: unexpected, meter: unexpected,
      stageSlots: () => null, deskRows: () => [], deskRunning: () => ({}), runRateUsd: () => null, hqPaid: () => null, worldHosts: () => [],
      placedBatches: () => ({}), leases: () => [], rosterSampleMin: () => 5 });
    const rosterDir = join(deps.root, 'vm-roster'); mkdirSync(rosterDir, { recursive: true });
    const review = async (at: Date) => {
      deps.now = at;
      writeFileSync(join(rosterDir, 'snapshot.json'), JSON.stringify({ ts: at.toISOString(), vms: [{ host: 'aws2', status: 'running', inMap: true, protect: false }] }));
      if ((await runSpotNode(recipe.replace(/^cmd:res-spot-/u, ''), deps)).outcome !== 'ok') return 'tick-fail';
      const rows = readResourceLedger(ledger).map(r => r as { event: string; host?: string; decision?: string; at?: string }).filter(r => r.event === 'world-on-demand-review' && r.host === 'aws2');
      return rows.at(-1)?.decision ?? 'none';
    };
    const reviewKeep = await review(now);
    const reviewDue = await review(new Date('2026-12-22T03:00:00Z'));
    const seen = {
      refusals, leasesBefore, lease: { prefix: kept.lease.reason.startsWith(pol.keepReasonPrefix), actor: kept.actorId, extended: [kept.extended, again.extended], same: kept.lease.id === again.lease.id, rows: leaseRows },
      burstHostRow: existsSync(burstHostsPath(leaseRoot)) && readFileSync(burstHostsPath(leaseRoot), 'utf8').includes('aws2'),
      roster: { keepNow, expired }, review: { reviewKeep, reviewDue },
    };
    ctx.recorder.event('ondemand-keep-lease', seen);
    const want = {
      refusals: ['--work-kind', '--review-date', '--until', 'aws3'], leasesBefore: 0,
      lease: { prefix: true, actor: 'vm:aws2', extended: [false, true], same: true, rows: 1 },
      burstHostRow: false, roster: { keepNow: ['none:keep'], expired: ['stop:lease-expired'] }, review: { reviewKeep: 'keep', reviewDue: 'drain-proposal' },
    };
    return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'keep door', diff: JSON.stringify({ seen, want }) };
  },
}];
