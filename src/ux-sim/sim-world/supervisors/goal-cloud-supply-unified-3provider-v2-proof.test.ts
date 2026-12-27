import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeFacts, nodeLaunch, loadFleet, nodeGuard, nodeDecide, nodeRetire, saveFleet, type SpotOffer } from '../../../res-graphs/spot-workers.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';

// Synthetic cloud responses at the actual guardian/OP supply entry point. No cloud credentials or subprocess lifecycle is involved.
test('supervisors/GOAL-CLOUD-SUPPLY-UNIFIED-3PROVIDER-V2-PROOF', async () => {
  const root = mkdtempSync(join(tmpdir(), 'supply-proof-'));
  try {
    const w = spotWorld(root), d = w.deps();
    const base = d.policy.offers[0]!;
    const offers = ['spot', 'on-demand'].flatMap(market => ['aws', 'gcp', 'azure'].map(provider => ({ ...base,
      id: `${provider}-${market}`, provider, market, type: provider === 'azure' ? 'Standard_D4s_v5' : `${provider}-shape`, memGb: 16, maxHourlyUsd: 0.6,
    } as SpotOffer)));
    d.policy = { ...d.policy, offers, replaceOffers: [], spot: { ...d.policy.spot, first: null } }; // the order here is by score alone
    d.ratesTsv = () => 'vm\taws-shape\tregion\tlinux\t0.5\nvm\tgcp-shape\tregion\tlinux\t0.5\nvm-spot\tgcp-shape\tregion\tlinux\t0.05\n';
    let allSpotOut = false, unknown = false;
    const calls: string[] = [], remnants = new Set<string>();
    d.spotAsync = async (step, host, offer) => {
      const ok = (v: unknown) => ({ status: 0, stdout: JSON.stringify(v), stderr: '' });
      if (step === 'price') return ok({ usd: 0.05 });
      if (step === 'score') return ok({ score: offer?.provider === 'aws' ? 10 : offer?.provider === 'gcp' ? 5 : 1 });
      if (step === 'launch') {
        calls.push(String(offer?.id));
        if (unknown) return { status: 1, stdout: '', stderr: 'uncertain create' };
        if (offer?.market === 'spot' && (allSpotOut || offer.provider === 'aws')) return { status: 4, stdout: '', stderr: 'stockout' };
        if (offer?.market === 'on-demand' && offer.provider !== 'azure') return { status: 6, stdout: '', stderr: 'quota' };
        remnants.add(host); return ok({ instanceId: `synthetic-${host}` });
      }
      if (step === 'terminate') { remnants.delete(host); return ok({ remnants: 0 }); }
      return d.spot(step, host, offer);
    };
    await nodeFacts(d);
    const req = { regular: true, ttlMin: 60, ramGiB: 16, budgetUsd: 2, reason: 'Synthetic supply', requester: 'OP' };
    const first = await nodeLaunch(d, undefined, req);
    expect(first.outcome).toBe('ok');
    expect(calls).toEqual(['aws-spot', 'gcp-spot']);
    expect(loadFleet(d.root).workers.find(w => w.host === first.host)?.market).toBe('spot');
    // The first machine finished its start, so it is no open try there.
    const booked = loadFleet(d.root), started = booked.workers.find(w => w.host === first.host)!;
    started.state = 'ready'; started.readyAt = d.now.toISOString(); saveFleet(d, booked);
    // A type that was out of stock waits before the next try.
    const afterWait = () => { d.now = new Date(+d.now + d.policy.scaleUp.failureBackoffMin * 60_000); };
    allSpotOut = true; calls.length = 0; afterWait();
    d.machineScale = { stateRoot: root, world: () => ({ hosts: [{ host: 'recovering', roles: ['gate'], paid: false,
      paidApproved: false, hq: false, health: 'unhealthy', registryHealth: 'sanitizing', priority: 1, ncpu: 8,
      note: null, source: 'ledger', guardian: { restoreEta: new Date(+d.now + 7200000).toISOString() } }] }) };
    await nodeFacts(d);
    const second = await nodeLaunch(d, undefined, req);
    expect(second.outcome).toBe('ok');
    expect(calls).toEqual(['aws-spot', 'gcp-spot', 'azure-spot', 'aws-on-demand', 'gcp-on-demand', 'azure-on-demand']);
    const rows = readFileSync(join(d.root, 'spot-workers/events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(r => r.kind === 'supply-decision');
    expect(rows).toHaveLength(2);
    expect(rows[1].refusals.map((r: { id: string }) => r.id)).toEqual(calls.slice(0, -1));
    calls.length = 0; afterWait();
    await nodeFacts(d);
    await nodeLaunch(d, undefined, { ...req, regular: false });
    expect(calls).toEqual(['aws-spot', 'gcp-spot', 'azure-spot']);
    calls.length = 0;
    expect(await nodeLaunch(d, offers.find(o => o.market === 'on-demand'))).toMatchObject({ why: 'Fixed approval required' });
    expect(calls).toEqual([]);
    const automatic = spotWorld(join(root, 'automatic')).deps();
    automatic.policy = d.policy; automatic.ratesTsv = d.ratesTsv; automatic.spotAsync = d.spotAsync;
    await nodeFacts(automatic);
    await nodeLaunch(automatic);
    expect(calls.some(id => id.endsWith('on-demand'))).toBe(false);
    calls.length = 0;
    unknown = true; afterWait();
    await nodeFacts(d);
    await nodeLaunch(d, undefined, req);
    expect(calls).toEqual(['gcp-spot']); // ambiguous create never buys a second machine (the pool that kept running out is asked last)
    unknown = false;
    d.now = new Date(+d.now + 61 * 60_000); d.stateRoot = root;
    const runningJobs = () => [{ key: 'running-job', host: String(second.host), status: 'running' as const, runner: undefined, endedAt: undefined, updatedAt: d.now.toISOString() }];
    d.deskJobs = runningJobs;
    // IDLE-FIXED-MACHINE-ASKS: past its date the fixed one keeps its place and its work, and nobody is asked while it works.
    const asked: string[] = [], fixed = String(second.host);
    d.askOp = key => { asked.push(key); };
    d.placedBatches = () => ({});
    const fleetPath = join(d.root, 'spot-workers/fleet.json'), fleet = loadFleet(d.root);
    for (const row of fleet.workers.filter(w => remnants.has(w.host))) { row.state = 'ready'; row.stateAt = d.now.toISOString(); }
    writeFileSync(fleetPath, JSON.stringify(fleet));
    await nodeFacts(d);
    const factsPath = join(d.root, 'spot-workers/facts.json'), facts = JSON.parse(readFileSync(factsPath, 'utf8'));
    facts.at = d.now.toISOString(); facts.placed = {}; facts.desk = { [String(second.host)]: 1 };
    facts.demand = { ...facts.demand, plan: [], measuredStages: [], extra: 0 };
    writeFileSync(factsPath, JSON.stringify(facts));
    const row = () => loadFleet(d.root).workers.find(w => w.host === fixed);
    nodeGuard(d);
    expect([row()?.state, row()?.parkJobs, row()?.burstDraining, asked]).toEqual(['ready', undefined, undefined, []]);
    await nodeDecide(d);
    await nodeRetire(d);
    expect(remnants.has(fixed)).toBe(true);
    const receiptPath = join(root, 'finished-job.json'); writeFileSync(receiptPath, '{}');
    d.deskJobs = () => [{ key: 'running-job', host: String(second.host), status: 'done', runner: undefined, endedAt: d.now.toISOString(), updatedAt: d.now.toISOString(), result: { rc: 0, receiptPath } }]; facts.desk = {}; writeFileSync(factsPath, JSON.stringify(facts));
    // Spots go. The fixed one, now idle, stays in service and is asked about once, whichever way the call came. A question that did not
    // go out is asked again.
    d.askOp = () => { throw Error('no door to a person'); };
    nodeGuard(d);
    expect(row()?.deleteAsked).toBeUndefined();
    d.askOp = key => { asked.push(key); };
    for (const by of [undefined, undefined, fixed]) { nodeGuard(d); await nodeDecide(d); await nodeRetire(d, by); }
    expect([[...remnants], asked, row()?.state]).toEqual([[fixed], ['machine:' + fixed], 'ready']);
    // The value a person sets lets it go.
    expect((await setOpsValue({ key: 'machine-lifecycle.yaml#replace_deletes', value: 1, by: 'DIRECTOR', why: 'CEO «Synthetic yes»' }, { stateRoot: root })).ok).toBe(true);
    // Then expiry feeds the parkJobs path: a running job still prevents termination.
    const finished = d.deskJobs; d.deskJobs = runningJobs; facts.desk = { [fixed]: 1 }; writeFileSync(factsPath, JSON.stringify(facts));
    nodeGuard(d);
    expect(row()).toMatchObject({ state: 'draining', parkJobs: ['running-job'] });
    await nodeDecide(d);
    await nodeRetire(d);
    expect(remnants.has(fixed)).toBe(true);
    d.deskJobs = finished; facts.desk = {}; writeFileSync(factsPath, JSON.stringify(facts));
    nodeGuard(d);
    await nodeDecide(d);
    await nodeRetire(d);
    expect([...remnants].map(host => loadFleet(d.root).workers.find(w => w.host === host))).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
