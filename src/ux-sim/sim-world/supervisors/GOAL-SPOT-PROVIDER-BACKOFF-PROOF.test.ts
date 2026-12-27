// SPOT-PROVIDER-BACKOFF: one cloud's failure holds that cloud only, out of stock holds one machine type in one zone, and the same failure
// again and again stops that cloud with one incident. 12-22: every GCP spot failed at the same step, and each failure held AWS for 20 min.
import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyFleet, failureHolds, loadFleet, loadSpotPolicy, offerArg, prepId, saveFleet, type SpotWorker } from '../../../res-graphs/spot-workers.js';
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

test('ONE-FAILURE-ONE-POOL: one failure of a kind that works closes its own pool; the next machine of that kind starts in the same tick', async () => {
  const first = policy.offers.find(o => o.provider === 'aws' && o.market === 'spot'), kind = `aws/${first!.imageFamily}`;
  const { failureAt: _, endedAt: __, ...up } = failed('aws', 9, 0, 'onboarded');
  const good = { ...up, imageFamily: first!.imageFamily, state: 'ready', launchedAt: before(90), readyAt: before(80) } as SpotWorker;
  const broken = (i: number, min: number) => ({ ...failed('aws', i, min, noLogin(`user${i}`), first!.id), type: first!.type, zone: first!.zone, imageFamily: first!.imageFamily, prepId: prepId() }) as SpotWorker;
  const at = (workers: SpotWorker[], min = 0) => [...failureHolds({ workers }, policy, new Date(+NOW + min * 60_000)).keys()];
  expect(at([good, broken(1, 1)])).toEqual([`aws/spot/${first!.type}/${first!.zone}`]);
  expect(at([good, broken(1, 1)], backoff)).toEqual([]);
  const refused = (why: string) => at([good, { ...broken(1, 1), why }]);
  for (const why of ['launch failed: Could not connect to the endpoint URL', 'launch failed: ssh: connect timed out']) expect(refused(why)).toEqual([`aws/spot/${first!.type}/${first!.zone}`]);
  for (const why of ['launch failed: UnauthorizedOperation', 'launch failed: quota exceeded']) expect(refused(why)).toEqual([kind]);   // the next pool would be refused too
  expect(at([broken(1, 1)])).toEqual([kind]);                              // nothing of this kind ever got ready: the kind waits
  const again = [good, ...Array.from({ length: 5 }, (_, i) => broken(i + 1, 1 + (4 - i) * 5))];
  expect(at(again)).toEqual([kind]);                                      // for one reason again and again: the kind stops
  expect(at(again, 2 * providerStop.holdH * 60)).toEqual([]);              // and never longer than twice the wait, however many failed
  await world([good, broken(1, 1)], async w => {
    await w.walk('guardian-spot-workers');
    const offers = w.events().filter(e => e.kind === 'launch').map(e => String(e.offer));
    expect(offers.length).toBeGreaterThan(0);
    expect(offers).not.toContain(first!.id);
    expect(w.incidents).toEqual([]);
  }, undefined, 100);
});

test('a start the cloud account refused is not asked again there, and the same tick goes on to another cloud', async () => {
  const seen = async (status: number, words = 'quota: MaxSpotInstanceCountExceeded') => {
    const out: string[] = [];
    await world([], async w => {
      const d = w.deps();
      d.policy = { ...d.policy, spot: { ...d.policy.spot, first: null } };   // AWS has to be asked first to be refused first
      const spot: typeof d.spot = (step, host, offer) => {
        const provider = String(offer?.provider);
        if (step === 'launch') out.push(provider);
        if (step === 'price' && provider === 'gcp') return { status: 0, stdout: '{"usd":0.3}\n', stderr: '' };
        return step === 'launch' && provider === 'aws' ? { status, stdout: '', stderr: words } : d.spot(step, host, offer);
      };
      await w.walk('guardian-spot-workers', { ...d, spot, spotAsync: async (step, host, offer) => spot(step, host, offer) });
    });
    return out;
  };
  const refused = await seen(6);
  expect(refused[0]).toBe('aws');
  expect(refused.at(-1)).toBe('gcp');
  expect(new Set(refused).size).toBeGreaterThan(1);
  expect(refused.lastIndexOf('aws')).toBeLessThan(refused.indexOf('gcp'));
  expect(await seen(6, 'words nobody foresaw')).toEqual(refused);   // what counts is that it refused, not how it said so
  expect(new Set(await seen(1))).toEqual(new Set(['aws']));   // it may have left a machine behind: nothing more in this tick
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

// The real text of 12-23 06:49: a machine that was ready to join was given back and every AWS offer waited 20 minutes.
const busyLedger = 'onboard register exit 1: ledger write failed: acquireLockSync: timed out at /made-up/events.jsonl.lock after 240 attempts';
test('a busy HQ ledger holds no cloud: the next AWS machine launches in the same minute, and a run of real failures still counts', async () => {
  expect([...failureHolds({ workers: [failed('aws', 1, 1, busyLedger)] }, policy, NOW).keys()]).toEqual([]);
  await world([failed('aws', 1, 1, busyLedger)], async w => { await w.walk('guardian-spot-workers'); expect(launched(w)).toEqual(['aws']); });
  const real = run('gcp', providerStop.failures, 2), later = failed('gcp', 9, 1, busyLedger);
  expect(failureHolds({ workers: [...real, later] }, policy, NOW).get('gcp')).toStartWith('stopped:');
  expect(failureHolds({ workers: [...real.slice(1), later] }, policy, NOW).get('gcp')).toBe(`failed launch backoff (${backoff}분)`);
});

test('no first work is our own failure: it holds every cloud', () => {
  expect([...failureHolds({ workers: [failed('aws', 1, 1, 'no first work in 30 min')] }, policy, NOW).keys()]).toEqual(['*']);
});

test('no first work stays our own failure after the retirement writes its own reason', () => {
  const w = { ...failed('aws', 1, 1, 'Burst retirement'), state: 'draining', failureWhy: 'no first work' } as SpotWorker;
  expect([...failureHolds({ workers: [w] }, policy, NOW).keys()]).toEqual(['*']);
});

test('the kind that fails twice for one reason stops, and the other kind on that cloud goes on although it got ready in between', async () => {
  const images = [...new Set(policy.offers.filter(o => o.provider === 'aws' && o.market === 'spot').map(o => o.imageFamily))], x86 = 'made-up-x86', arm = images[0]!;
  const marker = (i: number, min: number, prep = 'made-up-prep') => ({ ...failed('aws', i, min, 'onboard sanitize exit 1: source_tree_fresh: unmanaged-or-worktree'), imageFamily: x86, prepId: prep }) as SpotWorker;
  const { failureAt: _, endedAt: __, ...up } = failed('aws', 9, 0, 'onboarded');
  const ready = { ...up, imageFamily: arm, state: 'ready', launchedAt: before(40), readyAt: before(30) } as SpotWorker;
  const kind = `aws/${x86}`, rows = [marker(1, 60), ready, marker(2, 25)], at = (workers: SpotWorker[], now = NOW, prep = 'made-up-prep') => failureHolds({ workers }, policy, now, prep);
  expect([...at(rows)]).toEqual([[kind, expect.stringMatching(/^stopped: 2 failures in a row .*unmanaged-or-worktree$/)]]);
  // Another build that changes how a machine is prepared: one try, not two. A build that does not change it opens nothing.
  expect(at(rows, NOW, 'repaired').size).toBe(0);
  const trial = { ...marker(3, 0, 'repaired'), state: 'joining', failureAt: undefined, endedAt: undefined, launchedAt: before(1) } as SpotWorker;
  expect(at([...rows, trial], NOW, 'repaired').get(kind)).toBe('one try at a time after a failure');
  // It did not help: the wait without a repair is twice as long now.
  const again = [...rows, marker(3, 0, 'repaired')], after = (h: number) => new Date(+NOW + h * 3_600_000);
  expect(at(again, after(providerStop.holdH), 'repaired').get(kind)).toStartWith('stopped: 3 failures');
  expect(at(again, after(2 * providerStop.holdH), 'repaired').get(kind)).toBeUndefined();
  await world(rows.map(w => ({ ...w, prepId: prepId() })), async w => {
    const d = w.deps(), offers = d.policy.offers.filter(o => o.provider === 'aws' && o.market === 'spot');
    await w.walk('guardian-spot-workers', { ...d, policy: { ...d.policy, offers: [{ ...offers[0]!, id: 'aws-x86', imageFamily: x86, maxHourlyUsd: offers[0]!.maxHourlyUsd }, ...offers] } });
    expect(w.incidents).toHaveLength(1);
    expect(w.incidents[0]).toStartWith(`${kind} spots stopped: `);
    expect(launched(w)).toEqual(['aws']);
    expect(w.events().filter(e => e.kind === 'launch').map(e => e.offer)).not.toContain('aws-x86');
    const row = loadFleet(d.root).workers.at(-1)!;
    expect(row).toMatchObject({ imageFamily: arm, prepId: prepId() });
  });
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
  const first = await wide([]), kinds = new Set(aws.map(o => o.imageFamily)).size;
  expect(first).toBeGreaterThan(1); expect(first).toBeLessThanOrEqual(providerStop.firstTries * kinds);
  expect(await wide(old)).toBe(kinds); // one of each kind
});

test('a real return for no first work holds no cloud while work waits: the placement is at fault', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spot-first-work-')); dirs.push(dir);
  const got = await firstWork(join(dir, 'never'), 'never');
  expect(got.retiredAt).toBe(got.first.ttlMin);
  expect(got.holds).toEqual([]);
  expect(got.relaunched).toBe(true);
  expect(got.repairs).toHaveLength(1);
});

test('after no first work every cloud rests for the whole wait when no work waits, and none rests while work waits', async () => {
  const returned = { ...failed('aws', 1, 0, 'Burst retirement'), state: 'gone', failureWhy: 'no first work' } as SpotWorker;
  const rests = (min: number, deskQueued: number) => failureHolds({ workers: [returned] }, policy, new Date(+NOW + min * 60_000), undefined, { deskQueued }).has('*');
  expect([0, backoff - 1, backoff].map(min => rests(min, 0))).toEqual([true, true, false]);
  expect([0, backoff - 1, backoff].map(min => rests(min, 1))).toEqual([false, false, false]);
  await world([returned], async w => { await w.walk('guardian-spot-workers'); expect(launched(w)).toEqual(['aws']); });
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
    expect(w.incidents[0]).toMatch(/^aws\/\S+ spots stopped: .*RunInstances/s);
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

test('a kind with no history gets no more first tries at once than the policy says', () => {
  const first = (n: number) => Array.from({ length: n }, (_, i) => ({ ...failed('gcp', i, 0, ''), state: 'launching', failureAt: undefined, endedAt: undefined }) as SpotWorker);
  const hold = (n: number) => failureHolds({ workers: first(n) }, policy, NOW).get('gcp');
  expect(hold(providerStop.firstTries - 1)).toBeUndefined();
  expect(hold(providerStop.firstTries)).toBe(`${providerStop.firstTries} first tries running`);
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
