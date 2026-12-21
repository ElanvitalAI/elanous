import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { livePaths, loadLandTrainPolicyFile, repeatedUnmeasuredHosts, runShard } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type ShardKind } from '../../../land-graph/train/plan.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PLACEMENT-BY-ACTION',
  title: 'Train spreads shards across ready workers and queues without fresh capacity',
  async run(ctx) {
    // Mission TMPDIR can be under production. Keep synthetic ledger writes outside it.
    const root = mkdtempSync('/tmp/placement-by-action-');
    const env = { RESOURCE_FACTS_LEDGER: join(root, 'world'), RESOURCE_FACTS_POLICY: join(root, 'absent'), ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
    const saved = Object.keys(env).map(k => [k, process.env[k]] as const);
    Object.assign(process.env, env);
    try {
      const paths = { ...livePaths(), stateRoot: root, ledgerFile: join(root, 'train') };
      const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
      const at = new Date().toISOString();
      const before = Array.from({ length: 53 }, () => ({ event: 'train.shard-attempt', shard: 'ratchet',
        host: 'fixed', verdict: 'unmeasured', carsKey: '[]', at: new Date(0).toISOString() }));
      writeFileSync(paths.ledgerFile, before.map(r => JSON.stringify(r)).join('\n') + '\n');
      const previous = repeatedUnmeasuredHosts(readFileSync(paths.ledgerFile, 'utf8'), 'ratchet', []);
      if (previous.size !== 1 || !previous.has('fixed')) return simWorldFailure('Incident history did not concentrate');
      const cars = [{ pr: 1, head: 'head', files: [], changedLines: 1, priorRefusals: 0, receipt: '' }];
      const seed = (host: string, meta: Record<string, unknown>) => recordWorldEvents([{
        event: 'world-actor', at, by: 'loop:guardian', actor: { id: 'host:' + host, kind: 'host', host,
          mode: 'owner', registered: true, owner: 'RES', meta: { roles: ['gate'], health: 'healthy', registryHealth: 'ready',
            readiness: { verdict: 'ready', at, failed: [], passed: ['base'] }, ncpu: 32, memAvailGb: 64,
            diskFreeMb: 65536, factsAt: at, load1: 0, ...meta } },
      }], process.env.RESOURCE_FACTS_LEDGER);
      seed('fixed', { load1: 1 });
      seed('tagged', { roles: [], tags: ['role:test-shard'], preemptible: true, load1: 2 + ctx.seed % 4 });
      seed('peer', { load1: 8 });
      seed('control', { hq: true });
      seed('broken', { readiness: { at, verdict: 'not-ready', failed: ['base'] } });
      seed('disk', { diskFreeMb: 1 });
      seed('stale', { factsAt: new Date(0).toISOString() });
      seed('missing', { load1: null });
      const orders: string[][] = [];
      const run = (kind: ShardKind) => runShard(paths, policy, kind, { host: 'fixed', spot: false }, 'head', 'main', cars,
        undefined, undefined, { execute: async (_, args, opts) => {
          const hosts = kind === 'tsc' ? opts.env!.LAND_TSC_HOSTS! : args[args.indexOf('--hosts') + 1]!;
          orders.push(hosts.split(' '));
          return { rc: 0, out: '' };
        } });
      for (const kind of ['ratchet', 'ratchet', 'ratchet', 'tsc', 'isolation', 'ratchet'] as const) await run(kind);
      const chosen = orders.map(o => o[0]);
      ctx.recorder.event('spread', { before: before.length, chosen, orders });
      if (chosen.join() !== 'fixed,tagged,peer,fixed,tagged,peer' ||
        orders.some(o => o.some(h => !['fixed', 'tagged', 'peer'].includes(h))))
        return simWorldFailure(JSON.stringify(orders), 'Unexpected train command or concentration');
      seed('fixed', { load1: 64 });
      seed('tagged', { roles: [], tags: ['role:test-shard'], memAvailGb: 1 });
      seed('peer', { load1: 64 });
      const result = await run('ratchet');
      const rows = readFileSync(join(root, 'gate-desk/events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
      const last = rows.at(-1);
      ctx.recorder.event('queue', { verdict: result.verdict, skipped: last.skipped });
      if (orders.length !== chosen.length || result.verdict !== 'unmeasured' || last.chosen !== null ||
        !last.skipped.disk?.includes('disk') || !last.skipped.fixed || !last.skipped.stale?.includes('stale') || !last.skipped.missing?.includes('missing') ||
        last.skipped.broken !== 'not-ready' || !readFileSync(paths.ledgerFile, 'utf8').includes('train.shard-resource-skip'))
        return simWorldFailure(JSON.stringify(last), 'Expected queue with measured refusal reasons');
      // No measured worker at all used to re-enable the unfiltered caller order.
      process.env.RESOURCE_FACTS_LEDGER = join(root, 'missing-only');
      seed('fixed', { load1: null });
      const unknown = await run('ratchet');
      const tail = JSON.parse(readFileSync(join(root, 'gate-desk/events.jsonl'), 'utf8').trim().split('\n').at(-1)!);
      if (orders.length !== chosen.length || unknown.verdict !== 'unmeasured' || !tail.skipped.fixed?.includes('missing'))
        return simWorldFailure(JSON.stringify(tail), 'Missing load must not restore fallback order');
      return { ok: true };
    } finally {
      for (const [key, v] of saved) if (v === undefined) delete process.env[key]; else process.env[key] = v;
      resetResourceFactsCache();
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
