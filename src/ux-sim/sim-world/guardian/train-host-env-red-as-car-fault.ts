import { join } from 'node:path';
import { judgeReadiness, loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { createTrainCheck } from '../../../land-graph/train/check.js';
import { finishShard, loadLandTrainPolicyFile, type LivePaths } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-HOST-ENV-RED-AS-CAR-FAULT',
  title: 'Rehost a train shard missing node-pty without blaming its cars',
  async run(ctx) {
    const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
    policy.check.shards = ['tsc'];
    const root = ctx.universeRoot;
    const paths: LivePaths = {
      seatState: root, repo: root, tools: root, stateRoot: root, ledgerFile: join(root, 'train.jsonl'),
      landLock: join(root, 'lock'), predictorFile: join(root, 'predictor'), knowhowFile: join(root, 'knowhow'),
    };
    const readinessPolicy = loadReadinessPolicy();
    const judged = judgeReadiness({
      os: 'Linux', arch: 'aarch64', bun: '1.3.4', node: 'v25.8.2', git: 'git version 2.43.0', tailnet: 'ok',
      disk_free_kb: String(200 * 1048576), mem_total_kb: String(32 * 1048576), epoch: '1797627893',
      repo: root, modules: root, native: 'ok', pty_spawn: 'missing:node-pty',
    }, readinessPolicy, 0);
    if (judged.verdict !== 'not-ready' || !judged.failed.includes('pty_spawn')) {
      return simWorldFailure(`Expected node-pty missing readiness failure, got ${JSON.stringify(judged)}`, 'Host readiness missed node-pty');
    }

    const cars = [{ pr: 17, head: 'a'.repeat(40), files: ['src/change.ts'], changedLines: 1, priorRefusals: 0, receipt: 'PREGATE-GREEN/17' }];
    for (const [diagnostic, spareFails, verdict, route] of [
      ["TS2307: Cannot find module 'node-pty'", false, 'green', 'cold,spare'],
      ["TS2307: Cannot find module 'node-pty'", true, 'unmeasured', 'cold,spare'],
      ['Preflight crashed with SIGSEGV', false, 'green', 'cold,spare'],
      ["TS2307: Cannot find module './missing'", false, 'red', 'cold'],
    ] as const) {
      const hosts: string[] = [];
      const ledgerRows: Record<string, unknown>[] = [];
      const blocked = new Set<string>();
      const healthFails: { host: string; kind: string; detail: string }[] = [];
      const check = createTrainCheck({
        now: () => 0,
        ledger: row => { ledgerRows.push(row); ctx.recorder.event('train', row); },
        check: async () => { throw new Error('Expected a sharded check'); },
        shards: {
          pool: async () => [{ host: 'cold', spot: false }, { host: 'spare', spot: false }],
          health: {
            blocked: () => blocked,
            fail: (host, kind, detail) => { healthFails.push({ host, kind, detail }); blocked.add(host); },
          },
          async run(kind, host, _commit, _main, bundle) {
            hosts.push(host.host);
            const failed = host.host === 'cold' || spareFails;
            const out = failed
              ? `TSC_ERR src/pty.ts(1,1): error ${diagnostic}\nTSC_PREFLIGHT result=failed host=${host.host}`
              : 'TSC_PREFLIGHT result=passed host=spare';
            return finishShard(paths, kind, host, host.host, bundle, false, 1000, 1, { rc: failed ? 1 : 0, out });
          },
        },
      }, policy);
      const result = await check('candidate', 'main', cars, false);
      ctx.recorder.event('train-outcome', { diagnostic, spareFails, hosts, result });
      if (result.verdict !== verdict || hosts.join(',') !== route)
        return simWorldFailure(`Expected ${verdict} via ${route}, got ${result.verdict} via ${hosts}`, 'Incorrect train fault attribution');
      if (diagnostic.includes('node-pty')) {
        const infraRow = ledgerRows.find(r => r.event === 'train.shard-infra-red' && r.host === 'cold');
        const rehostRow = ledgerRows.find(r => r.event === 'train.shard-rehost' && r.from === 'cold' && r.to === 'spare');
        const observed = healthFails.some(f => f.host === 'cold' && f.kind === 'tsc' && f.detail.includes('node-pty'));
        if (infraRow?.reason !== 'host/native-module' || !rehostRow || !observed || !blocked.has('cold')) {
          return simWorldFailure(
            `Expected host/native-module reason, guardian observation and rehost, got ${JSON.stringify({ infraRow, rehostRow, healthFails, blocked: [...blocked] })}`,
            'Missing guardian observation or host/native-module reason',
          );
        }
      }
    }
    return { ok: true };
  },
}];
