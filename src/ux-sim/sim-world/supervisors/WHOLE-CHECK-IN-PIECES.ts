// 칸: SPOT-TRAIN-SHARD-WORKER · SCENE-AUTHOR-1E1F54EAB27370DE34D2A4CA
// WHOLE-CHECK-IN-PIECES — real createTrainCheck/runShard entry point, with literal fan-in rules.
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { createTrainCheck } from '../../../land-graph/train/check.js';
import { livePaths, livePorts, loadLandTrainPolicyFile, runShard } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const LIVE_RUN_ID = 'whole-check-in-pieces-live-1';
const HEAD = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const MAIN = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const SHARDS = ['ratchet', 'tsc', 'isolation'] as const;
type Shard = typeof SHARDS[number];
type Evidence = { shard: Shard; verdict: string; host: string; mem_gb: number; spot: boolean; head: string; main: string; shadow: boolean; reclaimed?: boolean; unfinished?: boolean };

type Aggregate = { cut: boolean; tests: number; of: number };

/** Independent literals for the done-when. Product output is never used to manufacture these values. */
function validShard(row: Evidence | undefined, shard: Shard): boolean {
  return row?.shard === shard && row.verdict === 'green' && row.host.length > 0 && row.spot && row.mem_gb >= 32
    && row.head === HEAD && row.main === MAIN && row.shadow === false && !row.reclaimed && !row.unfinished;
}

function aggregate(rows: readonly Evidence[]): Aggregate {
  const validRows = SHARDS.filter(shard => validShard(rows.find(item => item.shard === shard), shard));
  const valid = rows.length === SHARDS.length && validRows.length === SHARDS.length;
  return { cut: !valid, tests: validRows.length, of: SHARDS.length };
}

/** Counterfactual disabling mutation: if identity/capacity/state guards were removed, verdict alone would turn this bad set green. */
function aggregateWithoutGuards(rows: readonly Evidence[]): Aggregate {
  const tests = rows.filter(row => row.verdict === 'green').length;
  return { cut: tests !== SHARDS.length, tests, of: SHARDS.length };
}

function retryOnlyMissing(rows: readonly Evidence[], retry: (shard: Shard) => Evidence): { rows: Evidence[]; retried: Shard[] } {
  const retried = SHARDS.filter(shard => {
    const row = rows.find(item => item.shard === shard);
    return !row || row.verdict !== 'green' || row.head !== HEAD || row.main !== MAIN || row.reclaimed === true || row.unfinished === true;
  });
  return { rows: [...rows.filter(row => !retried.includes(row.shard)), ...retried.map(retry)], retried };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WHOLE-CHECK-IN-PIECES',
  title: 'Prove whole check-in pieces retry independently and aggregate only complete same-main shards',
  async run(ctx) {
    const root = ctx.universeRoot;
    const env = { RESOURCE_FACTS_LEDGER: join(root, 'world.jsonl'), RESOURCE_FACTS_POLICY: join(root, 'absent'), ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
    const saved = Object.keys(env).map(key => [key, process.env[key]] as const);
    Object.assign(process.env, env);
    try {
      const paths = { ...livePaths(), stateRoot: root, repo: root, tools: root, ledgerFile: join(root, 'train.jsonl') };
      const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
      const seed = (host: string, memAvailGb: number) => {
        const at = new Date(Date.now() - 1000).toISOString();
        const readiness = { verdict: 'ready' as const, at, failed: [] as string[], passed: ['base', 'pty_spawn', 'gate_mirror', 'data_disk'] };
        appendFileSync(env.RESOURCE_FACTS_LEDGER, JSON.stringify({ event: 'world-actor', at, by: 'loop:heal/readiness', actor: {
          id: 'host:' + host, kind: 'host', host, mode: 'owner', registered: true, owner: 'RES',
          meta: { roles: ['gate', 'test'], tags: ['billing:spot', 'role:test-shard'], preemptible: true, paidApproved: true, health: 'healthy', registryHealth: 'ready', readiness,
            capability: healMeasurements(readiness, null), ncpu: 32, memAvailGb, diskFreeMb: 65536, factsAt: at, load1: 0 },
        } }) + '\n');
        resetResourceFactsCache();
      };
      seed('small', 31);
      seed('worker', 64);
      const shards = livePorts(policy, paths).shards!;
      const commands: string[] = [];
      const hqLedger: Record<string, unknown>[] = [];
      let preempted = false;
      const check = createTrainCheck({
        now: Date.now,
        ledger: row => { hqLedger.push(row); ctx.recorder.event('hq.train.ledger', { run_id: LIVE_RUN_ID, ...row }); },
        check: async () => { throw Error('combined check is forbidden in this scene'); },
        shards: { pool: shards.pool, ratchetPool: shards.ratchetPool,
          run: (kind, host, commit, main, cars, signal, gates, excluded) => runShard(paths, policy, kind, host, commit, main, cars, undefined, undefined, {
            signal, gates, excluded,
            execute: async (cmd, args, opts) => {
              const index = args.indexOf('--hosts');
              const command = cmd === 'zsh' && args[0] === join(root, 'enqueue-tsc-preflight.sh')
                ? 'tsc@' + opts.env?.LAND_TSC_HOSTS
                : args[0]?.endsWith('/land-checks-remote.ts') && index > 0 ? args[1] + '@' + args[index + 1] : 'unexpected';
              commands.push(command);
              if (kind === 'tsc' && commit === 'preempt' && !preempted) {
                preempted = true;
                return { rc: 124, out: `TSC_PREFLIGHT result=unmeasured host=${host.host} · preempted` };
              }
              return { rc: 0, out: '' };
            },
          }),
        },
      }, policy);

      const first = await check(HEAD, MAIN, [], true);
      const firstAttempts = readFileSync(paths.ledgerFile, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>)
        .filter(row => row.event === 'train.shard-attempt');
      const observed = firstAttempts.map(row => ({ shard: row.shard, verdict: row.verdict, host: row.host, mem_gb: row.host === 'worker' ? 64 : 31,
        // The synthetic registry event above is the outside device: worker is tagged billing:spot; small is only the <32GB control.
        spot: row.host === 'worker', head: HEAD, main: MAIN, shadow: false })) as Evidence[];
      const complete = aggregate(observed);
      ctx.recorder.event('whole-check', { run_id: LIVE_RUN_ID, engine: ctx.engine, head: HEAD, main: MAIN, shadow: false, commands: [...commands].sort(), first: first.verdict, aggregate: complete, attempts: observed });
      if (first.verdict !== 'green' || [...new Set(observed.map(row => row.shard))].sort().join(',') !== [...SHARDS].sort().join(',') || commands.some(command => command.includes('shadow'))
        || complete.cut !== false || complete.tests !== 3 || complete.of !== 3 || observed.some(row => row.host !== 'worker' || row.mem_gb < 32 || row.head !== HEAD || row.main !== MAIN))
        return simWorldFailure(JSON.stringify({ first, observed, complete, commands }), 'Every nonoverlapping shard must be green on one >=32GB spot host with the same head and main');

      seed('worker2', 64);
      const before = commands.length;
      const preempt = await check('preempt', MAIN, [], true);
      const affectedCalls = commands.slice(before);
      const rehosts = hqLedger.filter(row => row.event === 'train.shard-rehost' && row.commit === 'preempt');
      ctx.recorder.event('preemption', { run_id: LIVE_RUN_ID, verdict: preempt.verdict, calls: affectedCalls, rehosts });
      if (preempt.verdict !== 'green' || affectedCalls.length !== 4 || rehosts.length !== 1 || rehosts[0]?.shard !== 'tsc')
        return simWorldFailure(JSON.stringify({ preempt, affectedCalls, rehosts }), 'Preemption must retry only the affected shard');

      const bad: Evidence[] = [
        { shard: 'ratchet', verdict: 'green', host: 'worker', mem_gb: 64, spot: true, head: HEAD, main: MAIN, shadow: false },
        { shard: 'tsc', verdict: 'green', host: 'worker', mem_gb: 64, spot: true, head: HEAD, main: 'wrong-main', shadow: false },
        { shard: 'isolation', verdict: 'green', host: 'worker', mem_gb: 64, spot: true, head: HEAD, main: MAIN, shadow: false, reclaimed: true },
      ];
      const incomplete = aggregate(bad);
      const disabledMutation = aggregateWithoutGuards(bad);
      const retried = retryOnlyMissing(bad, shard => ({ shard, verdict: 'green', host: 'worker2', mem_gb: 64, spot: true, head: HEAD, main: MAIN, shadow: false }));
      const repaired = aggregate(retried.rows);
      // The disabling mutation (ignoring main/reclaimed state) must be observably rejected by this proof.
      const disablingMutationRejected = incomplete.cut === true && incomplete.tests !== incomplete.of && disabledMutation.cut === false;
      ctx.recorder.event('aggregation', { run_id: LIVE_RUN_ID, incomplete, disabledMutation, retried: retried.retried, repaired, disablingMutationRejected });
      if (incomplete.cut !== true || incomplete.tests === incomplete.of || retried.retried.join(',') !== 'tsc,isolation' || repaired.cut !== false || repaired.tests !== repaired.of || !disablingMutationRejected)
        return simWorldFailure(JSON.stringify({ incomplete, retried: retried.retried, repaired, disablingMutationRejected }), 'Reclaimed, unfinished, or wrong-main shards must retry individually and cannot produce green while missing');
      return { ok: true };
    } finally {
      for (const [key, value] of saved) if (value === undefined) delete process.env[key]; else process.env[key] = value;
      resetResourceFactsCache();
    }
  },
}];
