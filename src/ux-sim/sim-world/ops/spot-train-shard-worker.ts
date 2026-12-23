import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { createTrainCheck } from '../../../land-graph/train/check.js';
import { livePaths, livePorts, loadLandTrainPolicyFile, runShard } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-TRAIN-SHARD-WORKER',
  title: 'Dispatch train checks to eligible spot workers',
  async run(ctx) {
    const root = ctx.universeRoot;
    const env = { RESOURCE_FACTS_LEDGER: join(root, 'world.jsonl'), RESOURCE_FACTS_POLICY: join(root, 'absent'),
      ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
    const saved = Object.keys(env).map(key => [key, process.env[key]] as const);
    Object.assign(process.env, env);
    try {
      const paths = { ...livePaths(), stateRoot: root, repo: root, tools: root, ledgerFile: join(root, 'train.jsonl') };
      const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
      const seed = (host: string, memAvailGb: number) => {
        const nowMs = Date.now();
        const at = new Date(nowMs - 2000).toISOString();
        const measuredAt = new Date(nowMs - 1000).toISOString();
        const readiness = { verdict: 'ready' as const, at: measuredAt, failed: [] as string[], passed: ['base', 'pty_spawn', 'gate_mirror', 'data_disk'] };
        appendFileSync(env.RESOURCE_FACTS_LEDGER, JSON.stringify({ event: 'world-actor', at, by: 'loop:heal/readiness',
          actor: { id: 'host:' + host, kind: 'host', host, mode: 'owner', registered: true, owner: 'RES',
            meta: { roles: ['gate', 'test'], tags: ['billing:spot', 'role:test-shard'], preemptible: true, paidApproved: true, health: 'healthy',
              registryHealth: 'ready', readiness, capability: healMeasurements(readiness, null),
              ncpu: 32, memAvailGb, diskFreeMb: 65536, factsAt: measuredAt, load1: 0 } },
        }) + '\n');
        resetResourceFactsCache();
      };
      seed('short', 1);
      seed('worker', 64);
      const shards = livePorts(policy, paths).shards!;
      const commands: string[] = [];
      const trainEvents: Record<string, unknown>[] = [];
      let preemptedHost: string | undefined;
      const check = createTrainCheck({
        now: Date.now, ledger: row => { trainEvents.push(row); ctx.recorder.event('train', row); },
        check: async () => { throw Error('Unexpected combined check'); },
        shards: { pool: shards.pool, ratchetPool: shards.ratchetPool,
          run: (kind, host, commit, main, cars, signal, gates, excluded) =>
            runShard(paths, policy, kind, host, commit, main, cars, undefined, undefined, {
              signal, gates, excluded, execute: async (cmd, args, opts) => {
                const index = args.indexOf('--hosts');
                const command = cmd === 'zsh' && args[0] === join(root, 'enqueue-tsc-preflight.sh')
                  ? 'tsc@' + opts.env?.LAND_TSC_HOSTS
                  : args[0]?.endsWith('/land-checks-remote.ts') && index > 0 ? args[1] + '@' + args[index + 1] : 'unexpected';
                commands.push(command);
                if (kind === 'tsc' && commit === 'preempt' && !preemptedHost) {
                  preemptedHost = host.host;
                  return { rc: 124, out: `TSC_PREFLIGHT result=unmeasured host=${host.host} · preempted` };
                }
                return { rc: 0, out: '' };
              },
            }),
        },
      }, policy);
      const first = await check('candidate', 'base', [], true);
      if (first.verdict !== 'green') return simWorldFailure(JSON.stringify(first), 'Expected a measured green train');
      const attempts = readFileSync(paths.ledgerFile, 'utf8').trim().split('\n').map(line => JSON.parse(line))
        .filter(row => row.event === 'train.shard-attempt').map(row => row.shard + '@' + row.host + '=' + row.verdict).sort();
      ctx.recorder.event('dispatch', { commands, attempts, verdict: first.verdict });
      if (commands.sort().join() !== 'isolation@worker,ratchet@worker,tsc@worker' ||
          attempts.join() !== 'isolation@worker=green,ratchet@worker=green,tsc@worker=green')
        return simWorldFailure(JSON.stringify({ commands, attempts, first }), 'Expected all three remote spot checks');
      // Spot preemption on one shard rehosts only that shard to another >=32GB spot host without rerunning the whole train.
      seed('worker2', 64);
      const beforePreempt = commands.length;
      const preempt = await check('preempt', 'base', [], true);
      const preemptCalls = commands.slice(beforePreempt);
      const rehosted = trainEvents.filter(e => e.event === 'train.shard-rehost' && e.commit === 'preempt');
      ctx.recorder.event('preempt', { verdict: preempt.verdict, calls: preemptCalls, rehosted });
      if (preempt.verdict !== 'green' || preemptCalls.length !== 4 || rehosted.length !== 1 || rehosted[0]?.shard !== 'tsc')
        return simWorldFailure(JSON.stringify({ preempt, preemptCalls, rehosted }), 'Expected single-shard rehost on spot preemption');
      seed('worker', 1);
      seed('worker2', 1);
      const held = await check('next', 'base', [], true);
      ctx.recorder.event('no-capacity', { verdict: held.verdict, calls: commands.length });
      return held.verdict === 'unmeasured' && commands.length === beforePreempt + 4 ? { ok: true }
        : simWorldFailure(JSON.stringify({ commands, held }), 'No dispatch without capacity');
    } finally {
      for (const [key, value] of saved) if (value === undefined) delete process.env[key]; else process.env[key] = value;
      resetResourceFactsCache();
    }
  },
}];
