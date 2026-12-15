import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyFleet, guardSpot, loadFleet, loadSpotPolicy, runSpotNode, saveFleet, type SpotDeps, type SpotFacts, type SpotWorker } from './spot-workers.js';

const policy = loadSpotPolicy();
const now = new Date('2026-12-13T08:17:00Z');
const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
const prior = at(-Math.min(policy.fleet.idleMin, policy.launchWhen.maxFactAgeMin));
const workers: SpotWorker[] = ['host-a', 'host-b'].map(host => ({
  host, offerId: 'offer', provider: 'aws', market: 'spot', region: 'r', zone: 'z', type: 'r8g.2xlarge',
  instanceId: null, publicIp: null, tailnetIp: null, hourlyUsd: 0.213, state: 'ready',
  launchedAt: '2026-12-13T07:00:00Z', stateAt: '2026-12-13T07:00:00Z',
}));
const facts: SpotFacts = {
  at: now.toISOString(), autoscale: { at: now.toISOString(), pressureOn: true, sustained: true, why: 'test pressure', onDemandStartAllowed: false }, monthSpendUsd: 0, load: { 'host-a': 0.02, 'host-b': 0.02 },
  leases: [], desk: {}, demand: { extra: 3, why: 'waiting work' }, runRateUsd: 0, hoursLeft: 400,
};
const lease = {
  id: 'lease', host: 'host-b', state: 'active', requestedAt: facts.at, startedAt: facts.at, endsAt: at(60).toISOString(),
  ttlMin: 60, budgetUsd: null, reason: 'test', requester: 'test',
} as const;
const old = at(-policy.fleet.idleMin).toISOString();
const launch = (patch: Partial<SpotFacts>, matured = false) => {
  const fleet = { ...emptyFleet(), workers: structuredClone(workers) };
  if (matured) for (const worker of fleet.workers) Object.assign(worker, { lastBusyAt: old, lastDeskObservationAt: prior.toISOString() });
  const candidate = guardSpot(fleet, { ...facts, ...patch }, policy, now).find(c => c.action === 'launch');
  return { candidate, fleet };
};

test('the first zero-work observation allows expansion and starts the clock', () => {
  const { candidate, fleet } = launch({});
  expect(candidate?.allowed).toBe(true);
  expect(fleet.workers[0]?.lastBusyAt).toBe(facts.at);
});

test('a full policy window denies expansion even at high load', () => {
  expect(launch({ load: { 'host-a': 1, 'host-b': 1 } }, true).candidate?.deny).toMatch(/^spot host-a idle .*no add above the floor$/);
});

test('queued desk work permits expansion even when both workers have mature clocks', () => {
  expect(launch({ deskQueued: 218 }, true).candidate?.allowed).toBe(true);
});

test('running jobs and active leases reset the respective clocks', () => {
  const { candidate, fleet } = launch({ desk: { 'host-a': 3 }, leases: [lease] }, true);
  expect(candidate?.allowed).toBe(true);
  expect(fleet.workers.map(w => w.lastBusyAt)).toEqual([facts.at, facts.at]);
});

test('a recently finished desk job resets the clock to its completion time', () => {
  const completed = at(-1).toISOString();
  const { candidate, fleet } = launch({ desk: { 'host-a': 1 }, deskCompletedAt: { 'host-b': completed } }, true);
  expect(candidate?.allowed).toBe(true);
  expect(fleet.workers[1]?.lastBusyAt).toBe(completed);
});

test('a read failure breaks the persisted observation window without advancing lastBusyAt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-desk-idle-'));
  const deps = { root, now, policy } as SpotDeps;
  try {
    saveFleet(deps, { ...emptyFleet(), workers: workers.map(w => ({ ...w, lastBusyAt: old, lastDeskObservationAt: prior.toISOString() })) });
    const sample = async (time: Date, desk: SpotFacts['desk']) => {
      const next = { ...deps, now: time };
      writeFileSync(join(root, 'spot-workers/facts.json'), JSON.stringify({ ...facts, at: time.toISOString(), desk }));
      return runSpotNode('guard', next);
    };
    expect((await sample(now, null)).allowed).toContain('launch:-');
    expect(loadFleet(root).workers[0]).toMatchObject({ lastBusyAt: old, deskUnmeasured: true });
    const recovery = at(1);
    expect((await sample(recovery, {})).allowed).toContain('launch:-');
    expect(loadFleet(root).workers[0]?.lastBusyAt).toBe(recovery.toISOString());
    expect(loadFleet(root).workers[0]?.deskUnmeasured).toBeUndefined();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
