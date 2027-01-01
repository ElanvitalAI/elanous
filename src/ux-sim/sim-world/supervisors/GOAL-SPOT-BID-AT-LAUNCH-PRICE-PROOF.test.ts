import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { spotDrain } from '../../../worker/spot-park.js';
import { spotSurvival, liveDeps, loadFleet, parseSpotPolicy, runSpotNode, spotPolicyPath, type SpotDeps } from '../../../res-graphs/spot-workers.js';

async function launch(maxPrice?: string, outage = false, rates = true, interrupt = false) {
  const root = mkdtempSync(join(tmpdir(), 'spot-bid-'));
  try {
    const now = new Date('2026-12-21T20:00:00Z');
    const at = now.toISOString();
    const yaml = readFileSync(spotPolicyPath(), 'utf8');
    if (maxPrice) {
      const write = await setOpsValue({ key: 'guardian-spot-workers.yaml#spot.max_price', value: maxPrice, by: 'OP', why: 'simulate bid ceiling' }, { stateRoot: root });
      expect(write.ok).toBe(maxPrice !== 'invalid');
    }
    const policy = parseSpotPolicy(yaml, undefined, { stateRoot: root });
    policy.offers = policy.offers.filter(o => o.provider === 'aws' && o.market === 'spot');
    const first = policy.offers[0]!;
    mkdirSync(join(root, 'spot-workers'));
    writeFileSync(join(root, 'spot-workers', 'facts.json'), JSON.stringify({
      at, phase: 'hq_on_cloud', load: {}, leases: [], monthSpendUsd: 0, runRateUsd: 0, hoursLeft: 400, spotMonthUsd: 0,
      autoscale: { at, pressureOn: true, sustained: true, why: 'queued work', onDemandStartAllowed: false },
      demand: { extra: 3, why: 'queued work' },
    }));
    let seq = 0;
    const attempts: Record<string, unknown>[] = [];
    const deps: SpotDeps = {
      ...liveDeps({ input: { vars: { seatState: root, stateRoot: root } } }),
      root, now, policy, machineScale: { stateRoot: root, world: () => ({ hosts: [] }) }, newHost: () => 'spot-sim-' + ++seq, newWorkHold: () => null, meter() {}, meshPeers: () => [],
      ratesTsv: () => rates ? policy.offers.map(o => ['vm', o.type, o.region, 'linux', 0.4].join('\t')).join('\n') : '',
      spotAsync: async (step, host, args) => {
        if (step === 'launch') {
          attempts.push(args!);
          if (outage && args!.zone === first.zone) return { status: 4, stdout: '', stderr: 'InsufficientInstanceCapacity' };
        }
        const replies = { price: { usd: 0.1 }, score: { score: args?.id === first.id ? 10 : 5 },
          quota: { pool: 'spot', available: 100, units: 8 }, launch: { instanceId: host } };
        if (!(step in replies)) throw Error(step);
        return { status: 0, stdout: JSON.stringify(replies[step as keyof typeof replies]), stderr: '' };
      },
    };
    await runSpotNode('launch', deps);
    const workers = loadFleet(root).workers.filter(w => w.state === 'joining');
    if (interrupt) {
      const later = new Date(now.getTime() + 3_600_000);
      const notice = { schema: 1, source: 'aws-instance-action', noticeAt: later.toISOString(), goneBy: new Date(+later + 120_000).toISOString() };
      const watch: SpotDeps = { ...deps, now: later, facts: { ...deps.facts, retire() {} },
        spotAsync: async (step, host) => {
          const message = step === 'notice' ? { ...notice, host } : { state: 'terminated', reason: 'instance-terminated-by-price' };
          return { status: 0, stdout: JSON.stringify(message), stderr: '' };
        },
      };
      await runSpotNode('watch', watch);
      expect(spotDrain(root, workers[0]!.host)?.signal).toBe('interrupt');
      await runSpotNode('watch', { ...watch, spotAsync: async (step, ...args) => step === 'notice'
        ? { status: 5, stdout: '', stderr: '' } : watch.spotAsync!(step, ...args) });
      expect(spotSurvival(loadFleet(root))).toEqual({ completed: 3, classified: 3, survivalHoursP50: 1, evictionsByPrice: 3 });
    }
    return { attempts, workers, first };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('AWS Spot survives a +2% tick while the meter retains the observed quote', async () => {
  const { attempts, workers } = await launch();
  expect(workers.map(w => w.hourlyUsd)).toEqual([0.1, 0.1, 0.1]);
  const evicted = attempts.filter(a => 0.1 * 1.02 > Number(a.maxPriceUsd ?? 0.4));
  expect(evicted).toHaveLength(0);
  expect(attempts.every(a => !('maxPriceUsd' in a))).toBe(true);
});

test('capacity score selects the first pool, then spread and refill despite an AZ stockout', async () => {
  const { attempts, workers, first } = await launch(undefined, true);
  expect(attempts[0]?.id).toBe(first.id);
  expect(new Set(attempts.slice(0, 3).map(a => a.type)).size).toBe(3);
  expect(new Set(attempts.slice(0, 3).map(a => a.zone)).size).toBe(3);
  expect(workers).toHaveLength(3);
  expect(workers.every(w => w.zone !== first.zone)).toBe(true);
  expect(new Set(workers.map(w => w.zone)).size).toBe(3);
});

test('ratio uses on-demand, caps at parity and refuses unknown or zero-headroom bids', async () => {
  expect((await launch('invalid')).attempts[0]?.maxPriceUsd).toBeUndefined();
  expect((await launch('0.75')).attempts.map(a => a.maxPriceUsd)).toEqual(['0.3', '0.3', '0.3']);
  expect((await launch('2')).attempts[0]?.maxPriceUsd).toBe('0.4');
  expect((await launch('0.25')).attempts).toHaveLength(0);
  expect((await launch('0.75', false, false)).attempts).toHaveLength(0);
}, 60_000);

test('the real watcher hands interruption to graceful parking and records a later price termination', async () => {
  await launch(undefined, false, true, true);
});
