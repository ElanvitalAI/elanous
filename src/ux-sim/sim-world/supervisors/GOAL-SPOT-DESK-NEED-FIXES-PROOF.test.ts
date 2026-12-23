import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CapRow } from '../../../kit/gate-desk/capacity.js';
import { loadSpotPolicy, nodeFacts, nodeLaunch, nodeRetire, nodeStatus, nodeWatch,
  scaleUpInspection, type SpotFacts } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';

// Synthetic cloud/desk observations at production nodes; no process lifecycle changes (E2–E7 n/a).
const scene = 'supervisors/GOAL-SPOT-DESK-NEED-FIXES-PROOF';
const policy = loadSpotPolicy();
const offers = policy.offers.filter(o => o.market === 'spot');
async function run(check: (w: ReturnType<typeof spotWorld>, rows: CapRow[]) => Promise<void>, available = offers) {
  const dir = mkdtempSync(join(tmpdir(), 'desk-need-'));
  const rows: CapRow[] = [];
  const w = spotWorld(dir, { deskRows: () => rows, stageSlots: () => null,
    offerIds: available.map(o => o.id), monthlyKrw: policy.budget.monthlyKrw,
    prices: Object.fromEntries(offers.map(o => [o.id, o.maxHourlyUsd / 2])) });
  try { w.setPressure(false); await check(w, rows); }
  finally { w.restoreEnv(); rmSync(dir, { recursive: true, force: true }); }
}
function ask(at: string, lane = 'test-run'): CapRow {
  const need = policy.demand.slotsPerWorker * 2;
  return { v: 1, id: lane, type: 'request', by: 'GATE-DESK', kind: 'scale-up', lane,
    at, expiresAt: at, ttlMin: 1, slots: 1, why: 'Synthetic queue shortfall',
    reason: { queued: need, running: 0, room: 0, needSlots: need, oldestAgeMin: 1, estMin: 1, targetMin: 1 } };
}
const facts = (w: ReturnType<typeof spotWorld>): SpotFacts =>
  JSON.parse(readFileSync(join(w.root, 'spot-workers/facts.json'), 'utf8'));
const status = (w: ReturnType<typeof spotWorld>) =>
  JSON.parse(readFileSync(join(w.root, 'spot-workers/status.json'), 'utf8'));

test(scene + ' C1: offset and fractional timestamps select the earliest instant', async () => {
  await run(async (w, rows) => {
    rows.push(ask('2026-12-15T00:59:00Z'), ask('2026-12-15T09:58:00+09:00', 'pregate'));
    await nodeFacts(w.deps());
    expect(facts(w).demand?.desk?.needAskedAt).toBe('2026-12-15T09:58:00+09:00');
    rows.splice(0, rows.length, ask('2026-12-15T00:59:00.100Z'), ask('2026-12-15T00:59:00Z', 'pregate'));
    await nodeFacts(w.deps());
    expect(facts(w).demand?.desk?.needAskedAt).toBe('2026-12-15T00:59:00Z');
  });
});

for (const loss of ['preempt', 'retire'] as const) test(scene + ` C2: ${loss} preserves outstanding target without a re-ask`, async () => {
  await run(async (w, rows) => {
    w.setPressure(true);
    await w.walk('guardian-spot-workers', { ...w.deps(), stageSlots: () => ({ stages: { test: { queueDepth: policy.demand.slotsPerWorker } } }) });
    const original = w.fleet().workers[0]!;
    expect(original.state).toBe('ready');
    w.tick(1); w.setPressure(false);
    rows.push(ask(w.now.toISOString()));
    await nodeFacts(w.deps());
    const want = () => scaleUpInspection(w.fleet(), facts(w), w.deps().policy, w.now).want;
    const before = want();
    expect(before).toBe(3);
    w.tick(1);
    if (loss === 'preempt') {
      w.cloud[original.host]!.state = 'terminated';
      await nodeWatch(w.deps());
    } else {
      // SPOT-RETIRE-ONLY-WITHOUT-DEMAND: a worker is retired only once demand is gone, then the same ask returns.
      const asks = rows.splice(0, rows.length);
      await nodeFacts(w.deps());
      await nodeRetire(w.deps(), original.host);
      rows.push(...asks);
    }
    await nodeFacts(w.deps());
    expect(w.fleet().workers[0]!.state).toBe(loss === 'preempt' ? 'gone' : 'retired');
    expect(want()).toBe(before);
    const outstanding = rows[0]!;
    rows.splice(0, rows.length, ask(w.now.toISOString()));
    await nodeFacts(w.deps());
    expect(want()).toBe(2);
    rows.splice(0, rows.length, outstanding);
    await nodeFacts(w.deps());
    const launched = await nodeLaunch(w.deps());
    expect(launched.outcome, JSON.stringify(launched)).toBe('ok');
    expect(w.fleet().workers.filter(x => ['launching', 'joining', 'onboarding', 'ready'].includes(x.state))).toHaveLength(before);
  });
});

test(scene + ' C3: scoped AWS hold permits a GCP replacement through nodeLaunch and expires in status', async () => {
  // Retain the original two-cloud control and exercise the entire current catalog.
  for (const available of [offers.filter(o => o.provider === 'aws' || o.provider === 'gcp'), offers]) await run(async (w, rows) => {
    w.setPressure(true);
    await w.walk('guardian-spot-workers', { ...w.deps(), stageSlots: () => ({ stages: { test: { queueDepth: policy.demand.slotsPerWorker } } }) });
    const template = w.fleet().workers[0]!;
    const aws = offers.filter(o => o.provider === 'aws' && o.region === offers.find(o => o.provider === 'aws')!.region);
    const distinct = [...new Map(aws.map(o => [o.type + '/' + o.zone, o])).values()].slice(0, policy.massPreemption.count);
    expect(distinct).toHaveLength(policy.massPreemption.count);
    const fleet = w.fleet();
    fleet.workers = distinct.map(o => ({ ...template, ...o, host: o.id, offerId: o.id, state: 'gone', endedAt: w.now.toISOString() }));
    fleet.preemptions = fleet.workers.map(x => ({ host: x.host, t: w.now.toISOString(), source: 'cloud' }));
    // Reproduce a stale legacy global status left by the earlier launch path.
    fleet.massHoldUntil = new Date(w.now.getTime() + policy.massPreemption.holdMin * 60_000).toISOString();
    writeFileSync(join(w.root, 'spot-workers/fleet.json'), JSON.stringify(fleet));
    w.tick(1); w.setPressure(false);
    rows.push(ask(w.now.toISOString()));
    await nodeFacts(w.deps());
    const launched = await nodeLaunch({ ...w.deps(), ratesTsv: () => offers.map(o => `vm-spot\t${o.type}\t${o.region}\tlinux\t${o.maxHourlyUsd / 2}`).join('\n') });
    expect(launched.outcome, JSON.stringify(launched)).toBe('ok');
    const replacements = w.fleet().workers.filter(x => x.state === 'joining');
    expect(replacements).toHaveLength(2);
    if (available !== offers) expect(replacements.map(x => x.provider)).toEqual(['gcp', 'gcp']);
    expect(replacements.map(x => x.provider)).toContain('gcp');
    for (const worker of replacements) {
      expect(worker.provider).not.toBe('aws');
      expect(available).toContainEqual(expect.objectContaining({ id: worker.offerId, provider: worker.provider }));
    }
    let report = '';
    nodeStatus({ ...w.deps(), post: (_from, _to, body) => { report = body; return true; } });
    const scope = `${aws[0]!.provider}/${aws[0]!.region}`;
    expect(Object.keys(status(w).heldScopes)).toEqual([scope]);
    expect(status(w).hold).toBeNull();
    expect(w.fleet().massHoldUntil).toBeNull();
    expect(report).toContain(`Spot holds: ${scope}:`);
    // Unknown scope remains fail-closed, including the status's global compatibility field.
    const unknown = w.fleet();
    unknown.workers = unknown.workers.filter(x => x.host !== distinct[0]!.id);
    writeFileSync(join(w.root, 'spot-workers/fleet.json'), JSON.stringify(unknown));
    nodeStatus(w.deps());
    expect(Object.keys(status(w).heldScopes)).toEqual(['*']);
    expect(status(w).hold).not.toBeNull();
    w.tick(policy.massPreemption.holdMin + policy.massPreemption.windowMin);
    nodeStatus(w.deps());
    expect(status(w).heldScopes).toEqual({});
    expect(status(w).hold).toBeNull();
  }, available);
});
