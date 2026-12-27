import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { loadLandChecksPolicy, memFloorGb, reserveKindOf } from '../../../land-graph/land-checks-remote.js';
import { createTrainCheck } from '../../../land-graph/train/check.js';
import { livePaths, livePorts, loadLandTrainPolicyFile, runShard } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';

test('C1/U1 · filter before round robin, spread in one pass and report once per host window', async () => {
  const root = mkdtempSync('/tmp/train-skip-');
  const env = { RESOURCE_FACTS_LEDGER: join(root, 'world'), RESOURCE_FACTS_POLICY: join(root, 'absent'),
    ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
  const saved = Object.keys(env).map(k => [k, process.env[k]] as const);
  Object.assign(process.env, env);
  try {
    const paths = { ...livePaths(), stateRoot: root, ledgerFile: join(root, 'train') };
    const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
    const hosts = Array.from({ length: 3 }, (_, i) => 'fixture-' + i);
    const worker = { roles: ['gate'], preemptible: false };
    const slots = loadLandChecksPolicy().slots!;
    const floor = memFloorGb('isolation', slots, reserveKindOf(worker));
    const seed = (host: string, memAvailGb: number) => {
      const at = new Date().toISOString();
      recordWorldEvents([{ event: 'world-actor', at, by: 'loop:guardian', actor: {
        id: 'host:' + host, kind: 'host', host, mode: 'owner', registered: true, owner: 'RES',
        meta: { ...worker, health: 'healthy', registryHealth: 'ready', factsAt: at, ncpu: 32, load1: 0,
          readiness: { at, verdict: 'ready', passed: ['base', 'gate_mirror', 'pty_spawn', 'data_disk'], failed: [] }, diskFreeMb: 65536,
          capacity: { memGb: 64 }, memAvailGb },
      } }], env.RESOURCE_FACTS_LEDGER);
    };
    hosts.forEach((host, i) => seed(host, i ? 64 : floor - 1));
    policy.check.tscHosts = hosts.join(' ');
    policy.check.shards = ['tsc', 'isolation'];
    const shards = livePorts(policy, paths).shards!;
    const targets: string[] = [], commands: string[][] = [];
    const check = createTrainCheck({
      now: Date.now, ledger: () => {}, check: async () => { throw Error('Expected shards'); },
      shards: { ...shards, run: async (kind, target, commit, main, cars) => {
        targets.push(target.host);
        return runShard(paths, policy, kind, target, commit, main, cars, undefined, undefined, {
          execute: async (_, args, opts) => {
            const order = kind === 'tsc' ? opts.env!.LAND_TSC_HOSTS! : args[args.indexOf('--hosts') + 1]!;
            commands.push(order.split(' '));
            return { rc: 0, out: '' };
          },
        });
      } },
    }, policy);
    const result = await check('commit', 'main', [], true);
    expect(result.verdict).toBe('green');
    expect(targets).toEqual(hosts.slice(1));
    expect(commands.map(c => c[0]).sort()).toEqual(hosts.slice(1));
    expect(commands.flat()).not.toContain(hosts[0]);
    const skips = () => readFileSync(paths.ledgerFile, 'utf8').trim().split('\n')
      .map(line => JSON.parse(line)).filter(r => r.event === 'train.shard-resource-skip');
    const pool = await shards.pool();
    expect(shards.capable!('tsc', pool)).toHaveLength(2);
    expect(skips()).toMatchObject([{ host: hosts[0], ramGb: floor - 1 }]);
    seed(hosts[0]!, floor);
    expect(shards.capable!('isolation', pool)).toHaveLength(3);
    const at = new Date(Date.now() - (policy.check.hostUnmeasuredBench!.windowMin + 1) * 60_000).toISOString();
    writeFileSync(paths.ledgerFile, JSON.stringify({ ...skips()[0], at }) + '\n');
    expect(shards.capable!('tsc', pool)).toHaveLength(2);
    expect(skips()).toHaveLength(2);
  } finally {
    for (const [k, v] of saved) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    resetResourceFactsCache();
    rmSync(root, { recursive: true, force: true });
  }
});
