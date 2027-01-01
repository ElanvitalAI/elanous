import { spawn, spawnSync } from 'node:child_process';
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setOpsValue, syncSnapshot } from '../kit/ops-values/door.js';
import { loadFleet, loadSpotPolicy, failureHolds, nodeFacts, nodeLaunch, nodeWatch, offerArg, pullRoadTurn, runDrill, spotDaySpendUsd, spotStepTimeoutMs, type SpotFleet, type SpotOffer, type SpotWorker } from './spot-workers.js';
import { spotWorld } from '../ux-sim/sim-world/fleet/guardian-spot-workers.js';

const H = 3_600_000;

test('new waiting work lifts only the no-first-work hold', () => world(async (d, add) => {
  add({ stateAt: d.now.toISOString(), failureAt: d.now.toISOString(), failureWhy: 'no first work' });
  add({ host: 'stock', stateAt: d.now.toISOString(), failureAt: d.now.toISOString(), failureWhy: 'stock miss: unavailable' });
  const fleet = loadFleet(d.root);
  const holds = (facts?: Parameters<typeof failureHolds>[4]) => failureHolds(fleet, d.policy, d.now, undefined, facts);
  expect(holds().has('*')).toBe(true);
  expect(holds({ deskQueued: 0, demand: null }).has('*')).toBe(true);
  const waiting = holds({ deskQueued: 1, demand: null });
  expect(waiting.has('*')).toBe(false);
  expect([...waiting.keys()]).toEqual([...holds().keys()].filter(key => key !== '*'));
}));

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

test('a trial goes to the next kind only when the cloud has none, and says why it failed', async () => {
  for (const [status, words, asked] of [[4, 'no stock: made up', 2], [1, 'no answer: made up', 1]] as const) await world(async d => {
    const kinds = d.policy.offers.filter(o => o.market === 'spot').slice(0, 2).map(o => o.id), old = d.spotAsync!;
    let launches = 0;
    d.spotAsync = async (step, host, offer) => step === 'launch' ? (launches++, { status, stdout: '', stderr: words }) : old.call(d, step, host, offer);
    const out = await runDrill('drill-launch', d, kinds.join(','));
    expect([kinds.length, launches, out.outcome === 'ok', String(out.why).includes(words)]).toEqual([2, asked, false, status === 1]);
  });
});

test('the daily cap is its own ledger value: the month ceiling and the floor cap do not move, and only a quoted CEO decision writes it', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'daily-cap-'));
  try {
    const key = 'guardian-spot-workers.yaml#budget.stage_daily_cap_usd';
    syncSnapshot({ stateRoot }); // a money value is written only over a snapshot that exists (12-28)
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

test('how long a spot may sit idle is a ledger value: the two clocks move, nothing else does, and an out-of-range value is refused', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'idle-clock-'));
  try {
    const key = (name: string) => `guardian-spot-workers/fleet.yaml#fleet.${name}`;
    const before = loadSpotPolicy(undefined, stateRoot);
    const idleMin = before.fleet.idleMin - 10, ttlMin = before.fleet.firstWork!.ttlMin - 10, warnMin = ttlMin - 10;
    for (const [name, value] of [['idle.idle_min', idleMin], ['first_work.ttl_min', ttlMin], ['first_work.warn_min', warnMin]] as const)
      expect(await setOpsValue({ key: key(name), value, by: 'OP', why: 'synthetic' }, { stateRoot })).toMatchObject({ ok: true });
    expect((await setOpsValue({ key: key('idle.idle_min'), value: 0, by: 'OP', why: 'synthetic' }, { stateRoot })).ok).toBe(false);
    expect(loadSpotPolicy(undefined, stateRoot).fleet).toEqual({ ...before.fleet, idleMin, firstWork: { warnMin, ttlMin } });
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});

// 12-23 10:21 live: the ledger was locked for 20 s at the moment the cloud answered. The machine ran, its row said «launching», nobody used it.
test('the answer of a launch is written once a long lock on the ledger ends', () => world(async (d) => {
  const spot = { ...d.policy.offers[0]!, market: 'spot' } as SpotOffer, lock = join(d.root, 'spot-workers/fleet.lock'), old = d.spotAsync!;
  mkdirSync(join(d.root, 'spot-workers'), { recursive: true });
  d.spotAsync = async (step, host, offer) => {
    const answer = await old.call(d, step, host, offer);
    // Another writer takes the ledger right after the cloud answered and keeps it for longer than one wait.
    if (step === 'launch') { writeFileSync(lock, ''); spawn('sh', ['-c', 'sleep 23; rm "$0"', lock], { stdio: 'ignore' }); }
    return answer;
  };
  d.policy = { ...d.policy, offers: [spot], replaceOffers: [] };
  expect((await nodeLaunch(d, spot)).outcome).toBe('ok');
  expect(loadFleet(d.root).workers.map(w => [w.state, w.instanceId === null])).toEqual([['joining', false]]);
}), 60_000);

// 12-29 live: a pull-road start lost its answer, its machine ran, and every order to end it was refused for want of the machine number.
test('a pull-road spot whose row has no machine number is ended by its name, and its place at the relay is taken back', () => {
  const root = mkdtempSync(join(tmpdir(), 'end-by-name-')), log = join(root, 'log'), policy = loadSpotPolicy(), offer = policy.offers.find(o => o.provider === 'aws' && o.market === 'spot')!;
  const end = (machine: string, instanceId: string | null = null) => {
    writeFileSync(log, '');
    writeFileSync(join(root, 'aws'), `#!/bin/bash\necho "aws $2 $*" >> ${log}\n[[ $2 != describe-instances ]] || { [[ "$*" == *Name=tag:elanous-host,Values=spot-lost* ]] || exit 1; ${machine}; }\n`, { mode: 0o755 });
    writeFileSync(join(root, 'ssh'), `#!/bin/bash\necho "ssh $*" >> ${log}\n`, { mode: 0o755 });
    const r = spawnSync('bash', ['scripts/res/spot-actuator.sh', 'terminate', 'spot-lost', JSON.stringify({ ...offerArg(offer, policy), transport: 'gateway', instanceId, gateway: { admin: 'relay-admin' } })],
      { encoding: 'utf8', env: { ...process.env, HOME: root, ELANOUS_CLOUD_CLI_DIR: root, PATH: `${root}:${process.env.PATH}` } });
    return { rc: r.status, revoked: [...readFileSync(log, 'utf8').matchAll(/grant spot revoke (\S+)/g)].map(m => m[1]), ended: [...readFileSync(log, 'utf8').matchAll(/terminate-instances .*--instance-ids (\S+)/g)].map(m => m[1]) };
  };
  try {
    const id = 'i-0123456789abcdef0';
    expect(end(`echo ${id}`)).toEqual({ rc: 0, revoked: [id], ended: [id] });
    expect(end(`echo ${id}`, id)).toEqual({ rc: 0, revoked: [id], ended: [id] });
    expect(end('echo None')).toEqual({ rc: 0, revoked: [], ended: [] });
    expect(end('exit 1')).toEqual({ rc: 1, revoked: [], ended: [] });   // not known is not «no machine»
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a machine of ours that runs without an open row is reported, and one with a row is not', () => world(async (d, add) => {
  const raised: string[] = []; d.incident = { raise: x => { raised.push(x.key); return x.key; } };
  const offer = d.policy.offers.find(o => o.provider === 'aws' && o.market === 'spot')!, row = { offerId: offer.id, provider: offer.provider, market: 'spot' as const, region: offer.region, instanceId: 'i-0123456789abcdef0', state: 'ready' as const };
  add({ ...row, host: 'spot-ours' }); add({ ...row, host: 'spot-over', endedAt: d.now.toISOString(), state: 'gone' });
  const old = d.spotAsync as (...a: unknown[]) => Promise<unknown>;
  d.spotAsync = (async (step: string, ...rest: unknown[]) => step === 'list' ? { status: 0, stderr: '', stdout: JSON.stringify({ instances: [...['spot-ours', 'spot-over', 'spot-nobody'].map(host => ({ host, state: 'running' })), { host: 'spot-asleep', state: 'stopped' }] }) } : old.call(d, step, ...rest)) as typeof d.spotAsync;
  await nodeWatch(d);
  expect(raised.filter(k => k.startsWith('machine-without-row:'))).toEqual(['machine-without-row:spot-nobody', 'machine-without-row:spot-over']);
}));

test('a launch whose answer was lost anyway: a machine is a failure of ours, no machine costs nothing, no answer changes nothing', async () => {
  const after = async (stdout: string, run: (d: ReturnType<ReturnType<typeof spotWorld>['deps']>) => Promise<void> = async () => {}, late = 1) => world(async (d, add) => {
    const at = new Date(+d.now - spotStepTimeoutMs('launch', d.policy) * 2 - late).toISOString();
    add({ state: 'launching', market: 'spot', launchedAt: at, stateAt: at });
    cloud(d, { status: stdout ? 0 : 1, stdout, stderr: '' });
    await nodeWatch(d);
    await run(d);
  });
  await after('{"state":"running"}', async d => {
    expect(lost(d.root)).toMatchObject({ state: 'failed' });
    expect(failureHolds(loadFleet(d.root), d.policy, d.now).size).toBe(0);   // it holds no other launch
  });
  await after('{"state":"gone"}', async d => { expect(lost(d.root)).toMatchObject({ state: 'failed', costUsd: 0, endedAt: lost(d.root).launchedAt }); });
  await after('', async d => { expect(lost(d.root)).toMatchObject({ state: 'launching' }); });
  await after('{"state":"running"}', async d => { expect(lost(d.root)).toMatchObject({ state: 'launching' }); }, -60_000);   // a launch that may still answer
});

// The rounds are the real graphs, with demand that would launch.
async function lostRound(run: (w: ReturnType<typeof spotWorld>, launched: () => number) => Promise<void>, terminateRefused = false, market = 'spot') {
  const root = mkdtempSync(join(tmpdir(), 'lost-launch-')), w = spotWorld(root, { terminateRefused });
  try {
    w.setPressure(true);
    const d = w.deps(), offer = d.policy.offers[0]!;
    await nodeFacts(d);
    const at = new Date(+d.now - spotStepTimeoutMs('launch', d.policy) * 2 - 1).toISOString();
    // The offer of that name has moved to another place since.
    const row = { host: 'spot-lost', offerId: offer.id, provider: offer.provider, market, region: 'old-region', zone: 'old-zone', type: 'old-type',
      instanceId: null, publicIp: null, tailnetIp: null, hourlyUsd: 0.15, state: 'launching', launchedAt: at, stateAt: at } as unknown as SpotWorker;
    writeFileSync(join(d.root, 'spot-workers/fleet.json'), JSON.stringify({ ...loadFleet(d.root), workers: [row] }));
    w.cloud['spot-lost'] = { state: 'running' };
    await w.walk('guardian-spot-watch');
    expect(lost(d.root)).toMatchObject({ state: 'failed' });
    await run(w, () => w.calls.filter(c => c.startsWith('launch:')).length);
  } finally { w.restoreEnv(); rmSync(root, { recursive: true, force: true }); }
}

for (const market of ['spot', 'on-demand']) test(`the round after the find ends the ${market} machine at the place its row names, although a launch is due; the next round launches`, () => lostRound(async (w, launched) => {
  const d = w.deps(), asked: unknown[] = [], old = d.spotAsync!;
  d.spotAsync = async (step, host, offer) => { if (step === 'terminate') asked.push(offer); return old.call(d, step, host, offer); };
  expect(await w.walk('guardian-spot-workers', d)).toEqual(['facts', 'guard', 'decide', 'retire', 'report', 'done']);
  expect(asked).toMatchObject([{ provider: 'aws', region: 'old-region', zone: 'old-zone', type: 'old-type' }]);
  expect(w.cloud['spot-lost']!.state).toBe('terminated');
  expect(lost(d.root).endedAt).toBeDefined();
  expect(launched()).toBe(0);
  w.tick(10); w.setPressure(true);
  await w.walk('guardian-spot-workers');
  expect(launched()).not.toBe(0);
}, false, market));

test('a machine the cloud will not end is tried again after the backoff and holds no round until then', () => lostRound(async (w, launched) => {
  const ends = (host = 'spot-lost') => w.calls.filter(c => c === `terminate:${host}`).length, wait = w.deps().policy.scaleUp.failureBackoffMin;
  await w.walk('guardian-spot-workers');
  expect([ends(), launched()]).toEqual([1, 0]);
  // The end of another machine does not take the refused one along before its time.
  w.tick(wait / 2); w.setPressure(true);
  const { root } = w.deps(), fleet = loadFleet(root);
  writeFileSync(join(root, 'spot-workers/fleet.json'), JSON.stringify({ ...fleet, workers: [...fleet.workers, { ...lost(root), host: 'spot-other', retireFailedAt: undefined }] }));
  w.cloud['spot-other'] = { state: 'running' };
  await w.walk('guardian-spot-workers');
  expect([ends(), ends('spot-other')]).toEqual([1, 1]);
  w.tick(1); w.setPressure(true);
  await w.walk('guardian-spot-workers');
  expect(launched()).not.toBe(0);
  const before = ends();
  w.tick(wait); w.setPressure(true);
  await w.walk('guardian-spot-workers');
  expect(ends()).toBeGreaterThan(before);
}, true));

for (const [name, answers] of [['a cloud that never answers about a lost launch does', false], ['a held ledger does, with the answer already there,', true]] as const)
test(`${name} not keep the watch from the notice of another machine`, () => world(async (d, add) => {
  const at = new Date(+d.now - spotStepTimeoutMs('launch', d.policy) * 2 - 1).toISOString();
  add({ state: 'launching', market: 'spot', launchedAt: at, stateAt: at });
  add({ host: 'spot-told', offerId: d.policy.offers[0]!.id, state: 'ready', market: 'spot', instanceId: 'i-told' });
  d.policy = { ...d.policy, watch: { ...d.policy.watch, deadlineS: 3, writeReserveS: 1 } };
  const lock = join(d.root, 'spot-workers/fleet.lock');
  if (answers) { writeFileSync(lock, ''); spawn('sh', ['-c', 'sleep 2; rm "$0"', lock], { stdio: 'ignore' }); }
  const old = d.spotAsync!;
  let toldAt = 0;
  d.spotAsync = async (step, host, offer) => {
    if (host === 'spot-lost') return answers ? { status: 0, stdout: '{"state":"running"}', stderr: '' } : new Promise(() => {});
    if (step !== 'notice') return old.call(d, step, host, offer);
    toldAt = performance.now();
    return { status: 0, stderr: '', stdout: JSON.stringify({ schema: 1, host, provider: 'aws', reason: 'spot-preempt', source: 'aws-instance-action', noticeAt: d.now.toISOString(), goneBy: new Date(+d.now + 120_000).toISOString() }) };
  };
  const readBy = d.policy.watch.writeReserveS * 1000, doneBy = d.policy.watch.deadlineS * 1000, began = performance.now();
  expect(await nodeWatch(d)).toMatchObject({ wrote: ['spot-told'] });
  expect(toldAt - began).toBeLessThan(readBy);
  expect(performance.now() - began).toBeLessThan(doneBy);
  expect(lost(d.root)).toMatchObject({ state: answers ? 'failed' : 'launching' });
}));

test('a set share of new test and check spots takes the pull road', () => {
  const now = new Date('2026-12-29T04:00:00Z'), base = loadSpotPolicy();
  const spot = (more: Partial<SpotWorker> = {}) => ({ provider: 'aws', market: 'spot', stage: 'test', state: 'ready', launchedAt: now.toISOString(), stateAt: now.toISOString(), ...more }) as SpotWorker;
  const pulled = (more: Partial<SpotWorker> = {}) => spot({ transport: 'gateway', ...more });
  const turn = (percent: number, max_live: number, workers: SpotWorker[], next = spot(), gateway = {}) =>
    pullRoadTurn({ workers }, { ...base, gateway: { ...base.gateway!, admin: 'relay', group: 'sg-sim', share: { percent, max_live }, ...gateway } }, next, now);
  expect(base.gateway?.share?.percent).toBe(0);
  // one at a time
  expect([turn(1, 1, []), turn(1, 1, [spot(), pulled()]), turn(1, 1, [pulled({ endedAt: now.toISOString() })])]).toEqual([true, false, true]);
  // a quarter of the living ones, the new one counted, rounded up
  const six = Array.from({ length: 6 }, () => spot());
  expect([turn(25, 64, [...six, pulled()]), turn(25, 64, [...six, pulled(), pulled()]), turn(100, 64, [...six, pulled(), pulled()])]).toEqual([true, true, true]);
  expect(turn(25, 64, [...six, pulled(), pulled(), pulled()])).toBe(false);
  // off, not set up, another kind of work, another cloud
  expect([turn(0, 64, []), turn(100, 64, [], spot(), { admin: '' }), turn(100, 64, [], spot({ stage: 'impl' })), turn(100, 64, [], spot({ provider: 'gcp' }))]).toEqual([false, false, false, false]);
  // a failed start there: the next ones take the other road for a while
  const failed = (hours: number) => pulled({ state: 'failed', failureAt: new Date(+now - hours * H).toISOString() });
  const hold = base.scaleUp.providerStop.holdH;
  expect([turn(100, 64, [failed(hold / 2)]), turn(100, 64, [failed(hold + 1)])]).toEqual([false, true]);
});
