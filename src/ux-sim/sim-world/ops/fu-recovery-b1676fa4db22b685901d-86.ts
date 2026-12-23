// FU-RECOVERY-B1676FA4DB22B685901D-86 — A tsc red disproved by green hosts counts against the red spot host
// Incident (12-21): tsc for car 49250 went red on spot-aws-12211826-e8413691 and green on msb1 and spot-aws-12211826-f1d3c86a, so
// director-catch filed «Host environment suspected». The train re-checked and landed, but the red host stayed eligible for every
// next car. The scene drives the real train check (createTrainCheck) with the real shard-health ledger (trainShardHealth) in the
// universe: each red another host measures green is one failure on the red host, the second one benches it.
import { join } from 'node:path';
import type { Car } from '../../../land-graph/train/plan.js';
import { createTrainCheck } from '../../../land-graph/train/check.js';
import { loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { trainShardHealth } from '../../../land-graph/train/shard-health.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const RED = 'spot-aws-12211826-e8413691';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-RECOVERY-B1676FA4DB22B685901D-86',
    title: 'A tsc red disproved by green hosts counts against the red spot host',
    async run(ctx) {
      const root = ctx.universeRoot;
      const env = { ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
      const saved = Object.keys(env).map(key => [key, process.env[key]] as const);
      Object.assign(process.env, env);
      try {
        const base = parseLandTrainPolicy(loadLandTrainPolicyFile());
        const policy = { ...base, check: { ...base.check, shards: ['tsc' as const], avoidHosts: [] } };
        const health = trainShardHealth(root, { after: 2, windowMin: 45 });
        const placed: string[] = [];
        const check = createTrainCheck({
          now: Date.now,
          ledger: row => ctx.recorder.event('train', row),
          check: async () => { throw Error('Unexpected combined check'); },
          shards: {
            pool: async () => [{ host: RED, spot: true }, { host: 'msb1', spot: false }, { host: 'spot-aws-12211826-f1d3c86a', spot: true }],
            health,
            run: async (kind, target, commit) => {
              placed.push(`${commit}:${kind}@${target.host}`);
              return target.host === RED
                ? { verdict: 'red', detail: "src/x.ts(1,1): error TS2307: Cannot find module 'yaml'", signature: 'tsc:TS2307' }
                : { verdict: 'green', detail: 'tsc passed' };
            },
          },
        }, policy);
        const car = (pr: number): Car => ({ pr, head: '0769841387cf3aa710623f7b6bc1bbc5fe6807c8'.slice(0, 39) + String(pr % 10), receipt: 'pregate-' + pr } as Car);
        const verdicts: string[] = [];
        // car 49250: red on the spot host, the re-check (next host) green → strike one, not benched yet
        verdicts.push((await check('c49250-a', 'main', [car(49250)], false)).verdict);
        verdicts.push((await check('c49250-b', 'main', [car(49250)], false, 1)).verdict);
        const afterOne = [...health.blocked()];
        // car 49251: the host's red streak sends the red to another host for confirmation → green → strike two → benched
        verdicts.push((await check('c49251', 'main', [car(49251)], false)).verdict);
        const afterTwo = [...health.blocked()].sort();
        // car 49252: the benched host takes no shard
        verdicts.push((await check('c49252', 'main', [car(49252)], false)).verdict);
        const observed = { verdicts, afterOne, afterTwo, placed };
        ctx.recorder.event('dissent', observed);
        const want = {
          verdicts: ['red', 'green', 'green', 'green'],
          afterOne: [],
          afterTwo: ['spot-aws-12211826-e8413691'],
          placed: [
            'c49250-a:tsc@spot-aws-12211826-e8413691',
            'c49250-b:tsc@msb1',
            'c49251:tsc@spot-aws-12211826-e8413691',
            'c49251:tsc@msb1',
            'c49252:tsc@msb1',
          ],
        };
        if (JSON.stringify(observed) !== JSON.stringify(want))
          return simWorldFailure(JSON.stringify({ observed, want }), 'Expected the disproved red host to be benched after two strikes');
        return { ok: true };
      } finally {
        for (const [key, value] of saved) if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    },
  },
];
