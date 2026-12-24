import { join } from 'node:path';
import { appendJsonl } from '../../../kit/homeostasis/ledger.js';
import { catchTick } from '../../../kit/director-catch/live.js';
import { createTrainCheck } from '../../../land-graph/train/check.js';
import { loadLandTrainPolicyFile, ratchetPool, type LivePaths } from '../../../land-graph/train/live.js';
import { runLandTrain } from '../../../land-graph/train/body.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { readFileSync } from 'node:fs';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-HOST-ENVIRONMENT-SUSPECTED-2612231109',
  title: 'Host disagreement: signal and green-before-red attribution',
  async run(ctx) {
    const at = '2026-12-23T11:09:25.148Z';
    const main = '1a3e25a7b51c95b0119e4e5be18ac704e14ece77';
    const head = '03ac785cd6969992c4574d794fd51ec2dbe2f0c1';
    const car = { pr: 49475, head, receipt: 'pregate-49475' } as Car;
    const train = join(ctx.universeRoot, 'land-graph/train.jsonl');
    for (const [when, host, verdict, rc, sec] of [['2026-12-23T11:07:37.629Z', 'aws3', 'green', 0, 179], [at, 'aws11', 'red', 1, 104]] as const)
      appendJsonl(train, { at: when, event: 'train.shard-attempt', shard: 'ratchet', host, sec, rc, verdict, carsKey: JSON.stringify([[49475, head]]), timeoutSec: 1800, main });
    const now = Date.parse(at) + 1000;
    const active = catchTick(ctx.universeRoot, now, {
      snapshot: { at: now, count: 1 }, decisions: [], hosts: () => ['aws3', 'aws11'],
      git: () => ({ status: 0, stdout: '25', stderr: '' }), door: () => ({ rc: 0, out: '' }),
    }).result.active.filter(x => x.startsWith('Host environment suspected:'));
    ctx.recorder.event('recorded-attempt-signal', { active });
    if (JSON.stringify(active) !== JSON.stringify(['Host environment suspected:49475@03ac785cd6969992c4574d794fd51ec2dbe2f0c1/ratchet']))
      return simWorldFailure(JSON.stringify(active), 'Recorded host disagreement signal missing');
    // Exercise additional readings independently, each in its own ledger.
    const readSignal = (name: string, rows: object[], when = now) => {
      const root = join(ctx.universeRoot, name);
      for (const row of rows) appendJsonl(join(root, 'land-graph/train.jsonl'), row);
      return catchTick(root, when, {
        snapshot: { at: when, count: 1 }, decisions: [], hosts: () => ['aws3', 'aws11'],
        git: () => ({ status: 0, stdout: '25', stderr: '' }), door: () => ({ rc: 0, out: '' }),
      }).result.active.filter(x => x.startsWith('Host environment suspected:'));
    };
    const vote = (host: string, verdict: string, extra: object = {}) => ({ at, event: 'train.shard-attempt', shard: 'ratchet', host, verdict, carsKey: JSON.stringify([[49475, head]]), main, ...extra });
    const readings = {
      reversed: readSignal('reversed', [vote('aws3', 'red'), vote('aws11', 'green')]),
      sameHost: readSignal('same-host', [vote('aws3', 'green'), vote('aws3', 'red')]),
      differentMain: readSignal('different-main', [vote('aws3', 'green'), vote('aws11', 'red', { main: 'different' })]),
      infra: readSignal('infra', [vote('aws3', 'green'), vote('aws11', 'red', { infra: true })]),
    };
    if (JSON.stringify(readings) !== JSON.stringify({ reversed: ['Host environment suspected:49475@03ac785cd6969992c4574d794fd51ec2dbe2f0c1/ratchet'], sameHost: [], differentMain: [], infra: [] }))
      return simWorldFailure(JSON.stringify(readings), 'Signal readings incorrectly scoped');
    const failures: string[][] = [];
    const base = parseLandTrainPolicy(loadLandTrainPolicyFile());
    const check = createTrainCheck({
      now: () => now, ledger: row => ctx.recorder.event('train', row),
      check: async () => { throw Error('unexpected combined check'); },
      shards: {
        pool: async () => [{ host: 'aws3', spot: false }, { host: 'aws11', spot: false }],
        run: async (_kind, host) => host.host === 'aws3' ? { verdict: 'green', detail: 'passed' } : { verdict: 'red', detail: 'failed', signature: 'ratchet:failed' },
        health: { blocked: () => new Set<string>(), fail: (host: string, shard: string, detail: string) => { failures.push([host, shard, detail]); } } as never,
      },
    }, { ...base, check: { ...base.check, shards: ['ratchet'], avoidHosts: [], hostRedStreak: 0 } });
    const first = await check('first', main, [car], false);
    const second = await check('second', main, [car], false, 1);
    ctx.recorder.event('attribution', { first: first.verdict, second: second.verdict, failures });
    if (first.verdict !== 'green' || second.verdict !== 'red' || JSON.stringify(failures) !== JSON.stringify([['aws11', 'ratchet', 'red disproved by green on aws3']]))
      return simWorldFailure(JSON.stringify({ first, second, failures }), 'Green-before-red attribution missing');
    const paths = { stateRoot: ctx.universeRoot, ledgerFile: train, tools: ctx.universeRoot, repo: ctx.universeRoot } as LivePaths;
    const hosts = Object.fromEntries(['aaa', 'aws3', 'aws11'].map(host => [host, { roles: ['gate'], health: 'healthy' }]));
    const facts = resolveFacts({ actors: null, ledger: null, policy: { hosts } as never, tagSchema: loadHostTagSchema() });
    const config = { ...base, check: { ...base.check, shards: ['ratchet' as const], avoidHosts: [], hostUnmeasuredBench: { after: 2, windowMin: 45 } } };
    const other: Car = { pr: 49476, head: 'b'.repeat(40), files: ['src/other.ts'], changedLines: 1, priorRefusals: 0, receipt: 'green' };
    const realNow = Date.now;
    let clock = now;
    try {
      Date.now = () => clock;
      const pool = (cars: readonly Car[]) => ratchetPool(paths, config, cars, facts.hosts, ['aws11', 'aws3']);
      let unread = false;
      try { ratchetPool({ ...paths, ledgerFile: ctx.universeRoot }, config, [other], facts.hosts, ['aws11', 'aws3']); }
      catch { unread = true; }
      if (!unread) return simWorldFailure('unreadable ledger was treated as empty', 'Unread ledger did not fail');
      const selected = pool([other]).map(h => h.host);
      const used: string[] = [];
      const checkOther = createTrainCheck({
        now: () => clock, ledger: row => ctx.recorder.event('train', row),
        check: async () => { throw Error('unexpected combined check'); },
        shards: {
          pool: async () => [{ host: 'aws11', spot: false }, { host: 'aws3', spot: false }],
          ratchetPool: pool,
          run: async (_kind, host) => {
            used.push(host.host);
            // The recorded red host later stops responding. This is a fake external
            // device, not a claim that the recorded attempt itself hung.
            if (host.host === 'aws11') return await new Promise<never>(() => {});
            return { verdict: 'green', detail: 'ratchet passed' };
          },
        },
      }, config);
      const trainRun = runLandTrain([other], {
        now: () => clock, main: async () => main, ledger: row => ctx.recorder.event('train', row),
        build: async (_, cars) => ({ commit: other.head, merged: [...cars], conflicts: [] }),
        check: (commit, baseMain, cars, opts) => checkOther(commit, baseMain, cars, opts.isolation),
        land: async () => ({ landed: true, detail: 'fake merge API' }),
        predictor: () => ({ cars: {}, paths: {} }),
      }, config, { root: join(ctx.universeRoot, 'train-runs') });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const result = await Promise.race([
        trainRun,
        new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 1000); }),
      ]).finally(() => { if (timer) clearTimeout(timer); });
      if (!result) return simWorldFailure(JSON.stringify({ selected, used }), 'Release line stopped on unresponsive suspect host');
      if (JSON.stringify(selected) !== JSON.stringify(['aws3']) || JSON.stringify(result.landed.map(c => c.pr)) !== JSON.stringify([49476]) || used.join(',') !== 'aws3')
        return simWorldFailure(JSON.stringify({ selected, landed: result.landed, used, status: result.status }), 'Unaffected work did not land');
      clock = Date.parse(at) + 45 * 60_000;
      const expired = pool([other]).map(h => h.host);
      if (JSON.stringify(expired) !== JSON.stringify(['aws11', 'aws3']))
        return simWorldFailure(JSON.stringify(expired), 'Host hold did not expire');
      const recoveredHosts: string[] = [];
      const recoveredCheck = createTrainCheck({
        now: () => clock, ledger: row => ctx.recorder.event('recovered.train', row),
        check: async () => { throw Error('unexpected combined check'); },
        shards: {
          pool: async () => [{ host: 'aws11', spot: false }, { host: 'aws3', spot: false }],
          ratchetPool: pool,
          run: async (_kind, host) => { recoveredHosts.push(host.host); return { verdict: 'green', detail: 'recovered' }; },
        },
      }, config);
      const recovered = await recoveredCheck('recovered', main, [other], false);
      if (JSON.stringify(result.landed.map(c => c.pr)) !== JSON.stringify([49476]) || used.join(',') !== 'aws3' || recovered.verdict !== 'green' || JSON.stringify(recoveredHosts) !== JSON.stringify(['aws11']))
        return simWorldFailure(JSON.stringify({ recovered, recoveredHosts }), 'Expired host was not automatically used');
      const recorded = readFileSync(train, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
      if (!recorded.some(row => row.event === 'train.shard-attempt' && row.host === 'aws11' && row.verdict === 'red' && row.main === main))
        return simWorldFailure(JSON.stringify(recorded), 'Original red signal was lost');
      ctx.recorder.event('train.continues', { selected, landed: result.landed, used, expired });
      return { ok: true };
    } finally { Date.now = realNow; }
  },
}];
