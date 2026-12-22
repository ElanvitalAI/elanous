import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setOpsValue } from '../kit/ops-values/door.js';
import { loadFleet, loadSpotPolicy, nodeFacts, nodeLaunch, nodeWatch, spotDaySpendUsd, type SpotFleet, type SpotOffer, type SpotWorker } from './spot-workers.js';
import { spotWorld } from '../ux-sim/sim-world/fleet/guardian-spot-workers.js';

const H = 3_600_000;
async function world(run: (d: ReturnType<ReturnType<typeof spotWorld>['deps']>, add: (row: Partial<SpotWorker>) => void) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'failed-launch-'));
  try {
    const d = spotWorld(root).deps();
    await nodeFacts(d);
    const base = d.policy.offers[0]!;
    const add = (row: Partial<SpotWorker>) => {
      const fleet: SpotFleet = loadFleet(d.root);
      fleet.workers.push({ host: 'spot-lost', offerId: 'left-the-policy', provider: base.provider, market: 'on-demand', region: base.region, zone: base.zone, type: base.type,
        instanceId: null, publicIp: null, tailnetIp: null, hourlyUsd: 1.2768, state: 'failed', launchedAt: new Date(+d.now - 3 * H).toISOString(), stateAt: new Date(+d.now - 3 * H).toISOString(), ...row } as SpotWorker);
      writeFileSync(join(d.root, 'spot-workers/fleet.json'), JSON.stringify(fleet));
    };
    await run(d, add);
  } finally { rmSync(root, { recursive: true, force: true }); }
}
const cloud = (d: { spotAsync?: unknown }, answer: { status: number; stdout: string; stderr: string }, seen: unknown[] = []) => {
  const old = d.spotAsync as (...a: unknown[]) => Promise<unknown>;
  d.spotAsync = async (step: string, ...rest: unknown[]) => { if (step !== 'cloud') return old.call(d, step, ...rest); seen.push(rest[1]); return answer; };
};
const lost = (root: string) => loadFleet(root).workers.find(w => w.host === 'spot-lost')!;

// 12-21 10:04 live: a failed launch of a retired offer stayed open and added $17 to the next day's spend, which refused every spot.
test('a failed launch whose machine never existed stops counting as spend', () => world(async (d, add) => {
  const before = spotDaySpendUsd(loadFleet(d.root), d.now);
  add({});
  expect(spotDaySpendUsd(loadFleet(d.root), d.now)).toBeGreaterThan(before);
  const seen: { zone?: string; type?: string }[] = [];
  cloud(d, { status: 0, stdout: '{"state":"gone","reason":""}', stderr: '' }, seen);
  await nodeWatch(d);
  expect(lost(d.root)).toMatchObject({ endedAt: lost(d.root).launchedAt, costUsd: 0 });
  expect(seen[0]).toMatchObject({ zone: lost(d.root).zone, type: lost(d.root).type });
  expect(spotDaySpendUsd(loadFleet(d.root), d.now)).toBe(before);
}));

test('a machine that exists, an unanswered probe and a fresh failure stay open', async () => {
  for (const [answer, row] of [
    [{ status: 0, stdout: '{"state":"running"}', stderr: '' }, {}],
    [{ status: 1, stdout: '', stderr: 'probe failed' }, {}],
    [{ status: 0, stdout: '{"state":"gone"}', stderr: '' }, 'fresh'],
  ] as const) await world(async (d, add) => {
    add(row === 'fresh' ? { stateAt: d.now.toISOString() } : {});
    cloud(d, answer);
    await nodeWatch(d);
    expect(lost(d.root).endedAt).toBeUndefined();
  });
});

test('an explicit supply request is refused by the daily cap, with the cap named', () => world(async (d) => {
  const spot = { ...d.policy.offers[0]!, market: 'spot' } as SpotOffer;
  const launches: string[] = [], old = d.spotAsync!;
  d.spotAsync = async (step, host, offer) => { if (step === 'launch') launches.push(host); return old.call(d, step, host, offer); };
  const req = { regular: false, ttlMin: d.policy.fleet.idleMin, ramGiB: spot.memGb!, budgetUsd: spot.maxHourlyUsd * d.policy.budget.horizonH, reason: 'Synthetic supply', requester: 'OP' };
  d.policy = { ...d.policy, offers: [spot], replaceOffers: [], budget: { ...d.policy.budget, stageDailyCapUsd: 0.01 } };
  expect(await nodeLaunch(d, undefined, req)).toMatchObject({ outcome: 'none', why: 'stage daily budget cap $0.01' });
  expect(launches).toEqual([]);
  d.policy = { ...d.policy, budget: { ...d.policy.budget, stageDailyCapUsd: 100 } };
  expect((await nodeLaunch(d, undefined, req)).outcome).toBe('ok');
  expect(launches).toHaveLength(1);
  expect(readFileSync(join(d.root, 'spot-workers/events.jsonl'), 'utf8')).toContain('stage daily budget cap $0.01');
}));

test('the daily cap is its own ledger value: the month ceiling and the floor cap do not move, and only a quoted CEO decision writes it', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'daily-cap-'));
  try {
    const key = 'guardian-spot-workers.yaml#budget.stage_daily_cap_usd';
    const before = loadSpotPolicy(undefined, stateRoot);
    expect(before.budget.stageDailyCapUsd).toBeCloseTo(4000 / 30);
    expect((await setOpsValue({ key, value: 200, by: 'OP', why: 'CEO «synthetic»' }, { stateRoot })).ok).toBe(false);
    expect(await setOpsValue({ key, value: 200, by: 'DIRECTOR', why: 'CEO «synthetic»' }, { stateRoot })).toMatchObject({ ok: true });
    const after = loadSpotPolicy(undefined, stateRoot);
    expect(after.budget).toEqual({ ...before.budget, stageDailyCapUsd: 200 });
    expect(after.fleet).toEqual(before.fleet);
    expect((await setOpsValue({ key: 'vm-budget.yaml#monthly_cap_krw', value: 140000, by: 'DIRECTOR', why: 'CEO «synthetic»' }, { stateRoot })).ok).toBe(true);
    expect(loadSpotPolicy(undefined, stateRoot).budget.stageDailyCapUsd).toBe(100);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});
