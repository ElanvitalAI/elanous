import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import * as spawn from '../../../kit/hand-spawn/index.js';
import { resolveModel } from '../../../kit/hand-spawn/policy.js';
import { federationWithHand } from '../../../kit/hand-spawn/federation.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-INDEX-415C43',
  title: 'Hand spawn preserves launch and federation behavior across the module split',
  async run(ctx) {
    const home = ctx.universeRoot;
    const handsFile = join(home, 'hands.yaml');
    writeFileSync(handsFile, 'models:\n  sample: { provider: local, model: tiny }\n');
    const hands = spawn.loadHandsModels(handsFile);
    const policy: spawn.HandSpawnPolicy = {
      ...spawn.loadHandSpawnPolicy(),
      models: { demo: { runtime: 'eln', runtimes: ['eln'], hands: 'sample', prefix: 'HAND-D', pad: 2 } },
    };
    const plan = spawn.resolveModel('demo', policy, hands);
    const seat = spawn.nextHandName(plan.prefix, plan.pad, new Set(['HAND-D01']));
    const host = 'sim-host';
    const launch = spawn.agentArgv({ seat, host, home, dir: join(home, seat), platform: 'linux', plan }, policy);
    const before = 'seats:\n  OP: # keep\n    host: hq\nspaces:\n  lab:\n    seats:\n      - OP\n';
    const decl = spawn.federationDecl(plan, host);
    const after = spawn.federationWithHand(before, seat, decl, 'lab');
    const doc = parse(after);
    let refusal = '';
    try { spawn.resolveModel('demo', policy, hands, 'agy'); } catch (err) { refusal = (err as Error).message; }

    const index = readFileSync(join(import.meta.dir, '../../../kit/hand-spawn/index.ts'), 'utf8');
    const lines = index.split('\n').length - 1;
    const checks = {
      split: lines < 657 && spawn.resolveModel === resolveModel && spawn.federationWithHand === federationWithHand,
      launch: seat === 'HAND-D02' && launch.argv.join(' ') === 'eln --provider local --model tiny' && launch.env.length === 0,
      declaration: doc.seats['HAND-D02']?.host === 'sim-host' && doc.seats['HAND-D02']?.runtime === 'eln'
        && doc.seats['HAND-D02']?.model === 'tiny' && doc.spaces.lab.seats.join(',') === 'OP,HAND-D02',
      duplicate: spawn.federationWithHand(after, seat, decl, 'lab') === after,
      rollback: spawn.federationWithoutHand(after, seat, 'lab') === before,
      refusal: refusal === '--model demo runs on eln, not --runtime agy',
    };
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    ctx.recorder.event('hand-spawn', { checks, seat, refusal });
    ctx.recorder.event('simkit.metric', { lines, failed: failed.length });
    return failed.length ? simWorldFailure('Hand spawn failed checks: ' + failed.join(', ')) : { ok: true };
  },
}];
