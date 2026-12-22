// SPOT-PROVIDER-BACKOFF: one cloud's failure holds that cloud only, out of stock holds one machine type in one zone, and the same failure
// again and again stops that cloud with one incident. 12-22: every GCP spot failed at the same step, and each failure held AWS for 20 min.
import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyFleet, failureHolds, loadSpotPolicy, offerArg, saveFleet, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { firstWork } from './GOAL-SPOT-FIRST-WORK-PROOF.js';

const NOW = new Date('2026-12-22T09:40:00Z'), policy = loadSpotPolicy();
const { failureBackoffMin: backoff, providerStop } = policy.scaleUp;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const before = (min: number, from = NOW) => new Date(+from - min * 60_000).toISOString();
/** The real 12-22 text: the login name and the host differ, the reason does not. */
const noLogin = (user: string) => `onboard sanitize exit 1: source_tree_fresh: Cloning into '/home/${user}/source/elanous-agent'...\nfatal: could not read Username for 'https://github.com'`;
const failed = (provider: string, i: number, min: number, why: string, offerId = `${provider}-any`): SpotWorker => ({ host: `spot-${provider}-1222180${i}-bce0f95${i}`, offerId, provider, market: 'spot', region: 'r', zone: 'z', type: 't',
  instanceId: null, publicIp: null, tailnetIp: null, hourlyUsd: 0, state: 'failed', launchedAt: before(min + 3), stateAt: before(min), failureAt: before(min), endedAt: before(min), costUsd: 0, why } as SpotWorker);
const run = (provider: string, n: number, last: number, why = (i: number) => noLogin(`user${i}`)) => Array.from({ length: n }, (_, i) => failed(provider, i, last + (n - 1 - i) * (backoff + 1), why(i)));

async function world(workers: SpotWorker[], check: (w: ReturnType<typeof spotWorld>) => Promise<void>, stock?: Record<string, 'error' | 'nostock'>, queueDepth = 3) {
  const dir = mkdtempSync(join(tmpdir(), 'spot-provider-')); dirs.push(dir);
  const w = spotWorld(dir, { now: NOW, stageSlots: () => ({ stages: { ratchet: { queueDepth } } }), ...(stock ? { stock } : {}) } as Parameters<typeof spotWorld>[1]);
  try { w.setPressure(false); saveFleet(w.deps(), { ...emptyFleet(), workers }); await check(w); } finally { w.restoreEnv(); }
}
const launched = (w: ReturnType<typeof spotWorld>) => w.events().filter(e => e.kind === 'launch').map(e => String(e.offer).split('-')[0]);

test('a GCP failure one minute ago does not hold an AWS launch', async () => {
  await world(run('gcp', 1, 1), async w => {
    await w.walk('guardian-spot-workers');
    expect(launched(w)).toEqual(['aws']);
    const held = w.events().filter(e => e.kind === 'offer-skip' && String(e.id).startsWith('gcp')).map(e => e.why);
    expect(held.length).toBeGreaterThan(0);
    expect(new Set(held)).toEqual(new Set([`failed launch backoff (${backoff}분)`]));
    expect(w.incidents).toEqual([]);
  });
});

test('the same failure in a row stops that cloud with one reason in the incident; AWS goes on', async () => {
  await world(run('gcp', providerStop.failures, backoff + 1), async w => {
    await w.walk('guardian-spot-workers');
    expect(launched(w)).toEqual(['aws']);
    expect(w.incidents).toHaveLength(1);
    expect(w.incidents[0]).toMatch(/^gcp spots stopped: .*could not read Username/s);
  });
});

test('one try after the stop; a repeat stops it again, and a worker that got ready or another reason ends the run', () => {
  const at = (workers: SpotWorker[], now = NOW) => failureHolds({ workers }, policy, now).get('gcp');
  const three = run('gcp', providerStop.failures, 1);
  expect(at(three)).toStartWith('stopped:');
  expect(at(three.slice(1))).toBe(`failed launch backoff (${backoff}분)`);
  const later = new Date(+NOW + providerStop.holdH * 3_600_000);
  expect(at(three, later)).toBeUndefined();
  expect(at([...three, { ...failed('gcp', 9, 0, noLogin('user9')), launchedAt: before(3, later), stateAt: before(0, later), failureAt: before(0, later) }], later)).toStartWith('stopped:');
  expect(at(run('gcp', providerStop.failures, backoff + 1, i => ['join: timed out', 'launch failed: denied', noLogin('u')][i % 3]!))).toBeUndefined();
  const { failureAt: _, endedAt: __, ...live } = failed('gcp', 8, 0, 'onboarded');
  expect(at([...run('gcp', providerStop.failures, backoff + 1), { ...live, state: 'ready', readyAt: before(1), launchedAt: before(4) }])).toBeUndefined();
});

test('out of stock holds that machine type in that zone; the next one is tried in the same tick and later', async () => {
  const [first, second] = policy.offers.filter(o => o.provider === 'aws' && o.market === 'spot');
  const pool = (o: typeof first) => `aws/spot/${o!.type}/${o!.zone}`;
  const holds = failureHolds({ workers: [{ ...failed('aws', 1, 1, `stock miss: ${first!.id} exit 4`, first!.id), type: first!.type, zone: first!.zone }] }, policy, NOW);
  expect([...holds.keys()]).toEqual([pool(first)]);
  expect(holds.has(pool(second))).toBe(false);
  // Every AWS type out of stock: the next tick after the wait launches again, and no other cloud was held meanwhile.
  const stock = Object.fromEntries(policy.offers.map(o => [o.id, 'nostock' as const]));
  await world([], async w => {
    await w.walk('guardian-spot-workers');
    expect(launched(w)).toEqual([]);
    for (const id of Object.keys(stock)) delete stock[id];
    w.tick(backoff);
    await w.walk('guardian-spot-workers');
    expect(launched(w)).toEqual(['aws']);
  }, stock);
});

test('no first work is our own failure: it holds every cloud', () => {
  expect([...failureHolds({ workers: [failed('aws', 1, 1, 'no first work in 30 min')] }, policy, NOW).keys()]).toEqual(['*']);
});

test('no first work stays our own failure after the retirement writes its own reason', () => {
  const w = { ...failed('aws', 1, 1, 'Burst retirement'), state: 'draining', failureWhy: 'no first work' } as SpotWorker;
  expect([...failureHolds({ workers: [w] }, policy, NOW).keys()]).toEqual(['*']);
});

test('after a failure one machine is tried at a time there, also inside one tick that wants more', async () => {
  const aws = policy.offers.filter(o => o.provider === 'aws' && o.market === 'spot');
  const old = run('aws', providerStop.failures, providerStop.holdH * 60 + 1), hold = (workers: SpotWorker[]) => failureHolds({ workers }, policy, NOW).get('aws');
  const trial = { ...failed('aws', 7, 0, ''), state: 'joining', failureAt: undefined, endedAt: undefined, launchedAt: before(1) } as SpotWorker;
  expect(hold(old)).toBeUndefined();
  expect(hold([...old, trial])).toBe('one try at a time after a failure');
  expect(hold([...old, { ...trial, state: 'ready', readyAt: before(0) }])).toBeUndefined();
  const wide = async (workers: SpotWorker[]) => {
    let n = 0;
    await world(workers, async w => {
      const d = w.deps();
      await w.walk('guardian-spot-workers', { ...d, policy: { ...d.policy, offers: aws, scaleUp: { ...d.policy.scaleUp, stepMax: d.policy.fleet.maxWorkers } } });
      n = launched(w).length;
    }, undefined, 100);
    return n;
  };
  const first = await wide([]);
  expect(first).toBeGreaterThan(1); expect(first).toBeLessThanOrEqual(providerStop.failures);
  expect(await wide(old)).toBe(1);
});

test('a real return for no first work holds every cloud, although the retirement wrote its own reason', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spot-first-work-')); dirs.push(dir);
  const got = await firstWork(join(dir, 'never'), 'never');
  expect(got.retiredAt).toBe(got.first.ttlMin);
  expect(got.holds).toEqual([['*', `failed launch backoff (${backoff}분) · no first work`]]);
  expect(got.relaunched).toBe(false);
});

test('after no first work no cloud gets a machine for the whole wait, and one does when it is over', async () => {
  const returned = { ...failed('aws', 1, 0, 'Burst retirement'), state: 'gone', failureWhy: 'no first work' } as SpotWorker;
  await world([returned], async w => {
    for (const min of [0, backoff - 1, 1]) { w.tick(min); await w.walk('guardian-spot-workers'); if (min !== 1) expect(launched(w)).toEqual([]); }
    expect(launched(w)).toEqual(['aws']);
    expect(policy.offers.map(o => o.provider)).toContain('gcp');   // another cloud was there to try
  });
});

test('three launches refused by the cloud, each for another offer with another request id, count as one reason', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spot-refused-')); dirs.push(dir);
  const bin = join(dir, 'bin'); mkdirSync(bin); writeFileSync(join(dir, 'key'), 'made-up'); writeFileSync(join(dir, 'key.pub'), 'ssh-ed25519 made-up');
  const put = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  put('eln', `echo "export ${policy.providers.joinKeySecret}='made-up'"`);
  put('aws', `case "$1 $2" in 's3 cp') cat >/dev/null ;; 's3 presign') echo https://example.invalid/join ;; 'ec2 describe-images') echo ami-made-up ;;
'ec2 run-instances') echo "An error occurred (InternalError) when calling the RunInstances operation (reached max retries: 2): An internal error has occurred. Request ID: $REQUEST" >&2; exit 254 ;; esac`);
  const offers = policy.offers.filter(o => o.provider === 'aws' && o.market === 'spot').slice(0, providerStop.failures);
  // The text the real launch door gives for each refusal.
  const refused = offers.map((o, i) => spawnSync('bash', ['scripts/res/spot-actuator.sh', 'launch', `spot-aws-sim-${i}`, JSON.stringify({ ...offerArg(o, policy), sshKey: join(dir, 'key'), meshPeers: [] })],
    { encoding: 'utf8', env: { ...process.env, HOME: dir, ELANOUS_CLOUD_CLI_DIR: bin, REQUEST: `${i}7c1f0e2-4b5d-4c3a-9e8f-0a1b2c3d4e5${i}` } }));
  expect(new Set(refused.map(r => r.stderr)).size).toBe(offers.length);
  expect(refused[0]!.stderr).toContain('RunInstances');
  await world([], async w => {
    for (const [i, offer] of offers.entries()) {
      const d = w.deps();
      const spotAsync: typeof d.spotAsync = async (step, ...rest) => step === 'launch' ? { status: refused[i]!.status ?? 1, stdout: '', stderr: refused[i]!.stderr } : d.spotAsync ? d.spotAsync(step, ...rest) : d.spot(step, rest[0], rest[1]);
      await w.walk('guardian-spot-workers', { ...d, spotAsync, spot: (step, ...rest) => step === 'launch' ? { status: 1, stdout: '', stderr: refused[i]!.stderr } : d.spot(step, ...rest), policy: { ...d.policy, offers: [offer] } });
      if (i < offers.length - 1) w.tick(backoff);
    }
    expect(w.incidents).toHaveLength(1);
    expect(w.incidents[0]).toMatch(/^aws spots stopped: .*RunInstances/s);
  });
});

test('two offers for one machine type in one zone share the out of stock wait', async () => {
  const [first, second] = policy.offers.filter(o => o.provider === 'aws' && o.market === 'spot'), twin = { ...first!, id: `${first!.id}-twin` };
  await world([], async w => {
    const d = w.deps();
    await w.walk('guardian-spot-workers', { ...d, policy: { ...d.policy, offers: [first!, twin, second!] } });
    expect(w.calls.filter(c => c.startsWith('launch:')).join(' ')).not.toContain(twin.id);
    expect(w.events().filter(e => e.kind === 'launch').map(e => e.offer)).toEqual([second!.id]);
  }, { [first!.id]: 'nostock', [twin.id]: 'nostock' });
});

test('a provider with no history gets no more first tries at once than the failures that stop it', () => {
  const first = (n: number) => Array.from({ length: n }, (_, i) => ({ ...failed('gcp', i, 0, ''), state: 'launching', failureAt: undefined, endedAt: undefined }) as SpotWorker);
  const hold = (n: number) => failureHolds({ workers: first(n) }, policy, NOW).get('gcp');
  expect(hold(providerStop.failures - 1)).toBeUndefined();
  expect(hold(providerStop.failures)).toBe(`${providerStop.failures} first tries running`);
});

// Reasons as the fleet ledger holds them (12-12 and 12-22).
test.each([
  ['catch-up', ['03af223c', 'b664ab52', 'bfaa83c3'].map((id, i) => ({ host: `spot-aws-12121047-${id}`, instanceId: ['i-0c53de4330fd651d3', 'i-0fde1641146d35008', 'i-08973fb8d248b5928'][i]!,
    why: `onboard catchup exit 1: Connection to 100.${['79.11.85', '80.209.11', '82.246.85'][i]} closed by remote host.\r\ncatch-up to 4acd0acfad88 failed on spot-aws-12121047-${id}` }))],
  ['join', ['1470c0c2', '55aad2c8', '3d7a738b'].map(id => ({ host: `spot-aws-12221410-${id}`, instanceId: null, why: `join: tailnet ssh spot-aws-12221410-${id} failed (3 min)` }))],
])('three real %s failures count as one reason', (_, rows) => {
  const workers = run('aws', rows.length, 1).map((w, i) => ({ ...w, ...rows[i] }) as SpotWorker);
  expect(failureHolds({ workers }, policy, NOW).get('aws')).toStartWith('stopped:');
});

test('the machine, its offer and its zone in the text do not make the same failure look new', () => {
  const rows = run('aws', providerStop.failures, 1).map((w, i) => ({ ...w, offerId: `aws-spot-x-${i}`, zone: `zone-${i}`, instanceId: `machine-${i}`, why: `join: aws-spot-x-${i} machine-${i} in zone-${i} timed out` }) as SpotWorker);
  expect(failureHolds({ workers: rows }, policy, NOW).get('aws')).toStartWith('stopped:');
});
