import { join } from 'node:path';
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
    const cars = [{ pr: 17, head: 'a'.repeat(40), files: ['src/change.ts'], changedLines: 1, priorRefusals: 0, receipt: 'PREGATE-GREEN/17' }];
    for (const [diagnostic, spareFails, verdict, route] of [
      ["TS2307: Cannot find module 'node-pty'", false, 'green', 'cold,spare'],
      ["TS2307: Cannot find module 'node-pty'", true, 'unmeasured', 'cold,spare'],
      ['Preflight crashed with SIGSEGV', false, 'green', 'cold,spare'],
      ["TS2307: Cannot find module './missing'", false, 'red', 'cold'],
    ] as const) {
      const hosts: string[] = [];
      const check = createTrainCheck({
        now: () => 0,
        ledger: row => ctx.recorder.event('train', row),
        check: async () => { throw new Error('Expected a sharded check'); },
        shards: {
          pool: async () => [{ host: 'cold', spot: false }, { host: 'spare', spot: false }],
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
    }
    return { ok: true };
  },
}];
