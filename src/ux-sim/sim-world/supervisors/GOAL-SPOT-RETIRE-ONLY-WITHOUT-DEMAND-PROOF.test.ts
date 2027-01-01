import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyFleet, guardSpot, nodeRetire, nodeLaunch, saveFleet, type SpotFacts, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { reconcileStep, verifyStep } from '../../../../graphs/loop-agents/guardian/nodes/host-reconcile.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';

// Synthetic replay of the reported six-worker / 30-test-demand incident, at the live guard and actuator doors.
// Process lifecycle edges (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd): n/a; no process creation changed.
test('supervisors/GOAL-SPOT-RETIRE-ONLY-WITHOUT-DEMAND-PROOF · demand holds expiry and stale decisions; zero releases with reasons', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spot-demand-proof-'));
  try {
    const now = new Date('2026-12-21T12:00:00Z');
    const world = spotWorld(dir, { now, placedBatches: () => ({}), deskRunning: () => ({}) });
    const d = world.deps(), p = d.policy;
    const offer = p.offers.find(o => o.provider === 'gcp' && o.market === 'spot')!;
    const old = new Date(+now - (p.fleet.maxLifeH + 1) * 3600000).toISOString();
    const workers: SpotWorker[] = Array.from({ length: 6 }, (_, i) => ({
      host: `sim-demand-${i}`, offerId: offer.id, provider: offer.provider, market: offer.market,
      region: offer.region, zone: offer.zone, type: offer.type, instanceId: `sim-instance-${i}`,
      publicIp: null, tailnetIp: null, hourlyUsd: 0, state: 'ready', stage: 'test', launchedAt: old, stateAt: old,
      idleSince: old, zeroWorkSince: old, lastBusyAt: old,
    }));
    const fleet = { ...emptyFleet(), workers };
    const facts: SpotFacts = { at: now.toISOString(), autoscale: null, monthSpendUsd: 0,
      load: Object.fromEntries(workers.map(w => [w.host, 0])), leases: [], placed: {}, desk: {},
      demand: { extra: 6, why: 'synthetic queue', plan: [{ stage: 'test', forecast: 30, servable: 30, workers: 6 }] } };
    const state = join(d.root, 'spot-workers');
    mkdirSync(state, { recursive: true });
    const put = (file: string, value: unknown) => writeFileSync(join(state, file), JSON.stringify(value));
    saveFleet(d, fleet);
    const candidates = guardSpot(fleet, facts, p, now);
    expect(candidates.filter(c => c.action === 'retire' && c.allowed)).toEqual([]);
    expect(candidates.filter(c => c.action === 'retire' && c.deny?.includes('Servable demand'))).toHaveLength(6);
    facts.readinessReplace = Object.fromEntries(workers.map(w => [w.host, 'old readiness failure']));
    expect(guardSpot(fleet, facts, p, now).filter(c => c.action === 'retire' && c.allowed)).toEqual([]);
    facts.readinessReplace = null;
    // Inject an old allowed decision: both lifecycle dispatch and direct termination must recheck demand.
    put('decision.json', { choice: 'retire', host: workers[0]!.host, why: 'maximum lifetime reached' });
    put('candidates.json', { candidates: workers.map(w => ({ action: 'retire', host: w.host, allowed: true, why: 'maximum lifetime reached' })) });
    put('facts.json', facts);
    const lifecycle: string[] = [];
    await nodeRetire({ ...d, lifecycleIdle: async host => { lifecycle.push(host); } });
    expect(lifecycle).toEqual([]);
    await nodeRetire(d);
    expect(world.calls.filter(c => c.startsWith('terminate:'))).toEqual([]);
    expect(world.events().filter(e => e.kind === 'guard-deny' && e.action === 'retire')).toHaveLength(12);
    facts.demand!.plan![0]!.servable = 0;
    facts.at = old;
    put('facts.json', facts);
    await nodeRetire(d);
    expect(world.calls.filter(c => c.startsWith('terminate:'))).toEqual([]);
    facts.at = now.toISOString();
    put('facts.json', facts);
    await nodeRetire(d);
    expect(world.calls.filter(c => c.startsWith('terminate:'))).toHaveLength(6);
    expect(world.events().filter(e => e.kind === 'retire').map(e => e.reason)).toEqual(Array(6).fill('maximum lifetime reached'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('supervisors/GOAL-SPOT-RETIRE-ONLY-WITHOUT-DEMAND-PROOF · explicit census exclusions remain unmeasured, and evidence is reported', async () => {
  const root = mkdtempSync(join(tmpdir(), 'census-scope-proof-'));
  try {
    const schema = loadHostTagSchema(), now = new Date('2026-12-21T12:00:00Z');
    const providers = Object.keys(schema.reconcile.inventory!.excluded!);
    expect(providers).toEqual(['azure', 'runpod']);
    const census = { instances: [], measured: [...schema.reconcile.providers], unavailable: [] as string[] };
    const active: import('../../../kit/resource-facts/types.js').HostFact[] = [];
    const deps = { schema, now, census: async () => census, facts: () => ({ active, retired: [] }),
      recentlyProposed: () => false, escalate: () => true };
    expect((await reconcileStep(root, deps)).outcome).toBe('ok');
    expect(verifyStep(root, +now).outcome).toBe('ok');
    const inventory = JSON.parse(readFileSync(join(root, 'host-registry/reconcile/inventory.json'), 'utf8'));
    expect(inventory.excluded).toEqual(schema.reconcile.inventory!.excluded);
    expect(inventory.costReport.complete).toBe(false); // Excluded is never measured zero cost.
    // GUARDIAN-RECONCILE-CENSUS-BLIND-SCOPE (12-25): a blind cloud outside the reconcile providers is reported and does not fail the round.
    const reportedBlind = async (provider: string) => {
      expect((await reconcileStep(root, deps)).outcome).toBe('ok');
      expect(verifyStep(root, +now).outcome).toBe('ok');
      const { incidents, costReport } = JSON.parse(readFileSync(join(root, 'host-registry/reconcile/inventory.json'), 'utf8'));
      expect(incidents.filter((i: { kind: string }) => i.kind === 'census-blind').map((i: { provider: string }) => i.provider)).toEqual([provider]);
      expect(costReport?.complete ?? false).toBe(false); // no figure at all while a cloud is blind
    };
    for (const provider of providers) {
      active.push({ host: `sim-${provider}`, tags: [`cloud:${provider}`], roles: [], paid: true, paidApproved: false,
        hq: false, health: 'unknown', priority: 0, ncpu: null, note: null, source: 'ledger' });
      await reportedBlind(provider);
      active.length = 0;
      census.unavailable = [provider];
      await reportedBlind(provider);
      census.unavailable = [];
    }
    // A cloud the reconcile must measure still fails the round.
    census.unavailable = [schema.reconcile.providers[0]!];
    expect((await reconcileStep(root, deps)).outcome).toBe('fail');
    expect(verifyStep(root, +now).outcome).toBe('fail');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('supervisors/GOAL-SPOT-RETIRE-ONLY-WITHOUT-DEMAND-PROOF · GCP unknown quota stays held (OP scope boundary)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'quota-hold-proof-'));
  try {
    const now = new Date('2026-12-21T12:00:00Z');
    const world = spotWorld(dir, { now });
    const d = world.deps();
    d.policy = { ...d.policy, offers: d.policy.offers.filter(o => o.provider === 'gcp' && o.market === 'spot') };
    const state = join(d.root, 'spot-workers');
    mkdirSync(state, { recursive: true });
    writeFileSync(join(state, 'facts.json'), JSON.stringify({ at: now.toISOString(), autoscale: null, monthSpendUsd: 0,
      load: {}, leases: [], placed: {}, desk: {}, runRateUsd: 0, hoursLeft: 0, spotMonthUsd: 0,
      demand: { extra: 6, why: 'synthetic queue', stageLocal: true, plan: [{ stage: 'test', forecast: 30, servable: 30, workers: 6 }] } }));
    d.ratesTsv = () => d.policy.offers.map(o => `vm-spot\t${o.type}\t${o.region}\tlinux\t${o.maxHourlyUsd}\n`).join('');
    const spot = d.spot.bind(d);
    d.spotAsync = async (step, host, args) => step === 'quota' ? { status: 1, stdout: '', stderr: 'synthetic unavailable quota' } : spot(step, host, args);
    await nodeLaunch(d);
    expect(world.calls.filter(c => c.startsWith('launch:'))).toEqual([]);
    expect(world.events().filter(e => e.kind === 'offer-skip').map(e => e.why)).toContain('quota: cloud headroom unknown');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
