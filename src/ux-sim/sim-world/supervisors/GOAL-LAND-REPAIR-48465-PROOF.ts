import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { createTrainCheck } from '../../../land-graph/train/check.js';
import { finishShard, type LivePaths } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { redOf } from '../land/train-gates-without-types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const oldHead = '61066ceaa34f5aea3619a18706cd9115f995d197';
const repairedHead = '94a9e6434c636a667c8efa7fc9dcefaca38ee35e';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-48465-PROOF',
  title: 'Unknown shard workers remain unknown and a repaired head needs its own green receipt',
  async run(ctx) {
    // Exercise the existing real script and shard scene with the merged main definitions.
    for (const name of ['SCRIPT', 'SHARD']) {
      const red = await redOf(name, ctx.universeRoot);
      if (red !== null) return simWorldFailure(red, `Existing ${name} scene failed`);
    }

    const policy = parseLandTrainPolicy(readFileSync(join(repo, 'graphs/policies/land-train.yaml'), 'utf8'));
    policy.check.shards = ['tsc'];
    policy.check.hostRedStreak = 1;
    const stateRoot = join(ctx.universeRoot, 'shard');
    mkdirSync(stateRoot, { recursive: true });
    const paths = { repo, stateRoot, ledgerFile: join(stateRoot, 'train.jsonl') } as LivePaths;
    const rows: Record<string, unknown>[] = [];
    const check = createTrainCheck({
      now: () => 0,
      check: async () => ({ verdict: 'green', detail: 'unused' }),
      ledger: row => rows.push(row),
      shards: {
        pool: async () => [{ host: 'assigned', spot: false }],
        run: async (kind, host, commit) => finishShard(paths, kind, host, host.host, [], false, 60_000, 1,
          { rc: 1, out: 'TSC_ERR src/example.ts(1,1): error TS2322: incompatible type\nTSC_PREFLIGHT result=failed' }, { commit, policy }),
      },
    }, policy);
    const first = await check('candidate-1', 'main', [], false);
    const second = await check('candidate-2', 'main', [], false);
    const shards = rows.filter(row => row.event === 'train.shard');
    if (first.verdict !== 'red' || second.verdict !== 'red' || Object.keys(first.redHosts ?? {}).length !== 0
      || Object.keys(second.redHosts ?? {}).length !== 0 || shards.length !== 2 || shards.some(row => row.host !== null)
      || rows.some(row => row.event === 'train.shard-confirm')) {
      return simWorldFailure(JSON.stringify({ first, second, shards }), 'Unknown worker must not implicate the assigned host or create a streak');
    }

    const pr: PrInfo = { number: 48465, head: repairedHead, base: 'main', state: 'OPEN', draft: false,
      title: 'Train host environment repair', author: 'fixture', files: ['src/land-graph/train/live.ts'] };
    // These are simulated receipts, not a claim that a pregate has actually run.
    const green: Receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head: repairedHead, host: 'fixture',
      focused: ['src/land-graph/train/check.test.ts'], focusedExit: 0 };
    const attempts: string[] = [];
    const results: Record<string, string | undefined> = {};
    const cases: [string, Receipt | null][] = [
      ['missing', null], ['stale', { ...green, head: oldHead }],
      ['changed-tsc-red', { ...green, red: { failed: [{ name: 'changed-tsc', exit: 1 }] } }],
      ['conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }], ['green', green],
    ];
    for (const [name, receipt] of cases) {
      const root = join(ctx.universeRoot, name);
      mkdirSync(root, { recursive: true });
      const tick = await tickLand({ stateRoot: root, now: () => new Date('2026-12-26T00:00:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr, receipt: () => receipt, olderReceiptHead: () => null,
        focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { attempts.push(name); return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
      });
      if (tick.error) return simWorldFailure(tick.error, `${name} tick failed`);
      results[name] = tick.decisions.find(row => row.pr === 48465)?.cls;
    }
    ctx.recorder.event('land.repair.48465.proof', { results, attempts });
    if (results.missing !== 'no-receipt' || results.stale !== 'no-receipt' || results['changed-tsc-red'] !== 'pregate-red'
      || results.conflict !== 'merge-conflict' || attempts.join(',') !== 'green') {
      return simWorldFailure(JSON.stringify({ results, attempts }), 'Only a green receipt for the repaired head may land');
    }
    return { ok: true };
  },
}];
