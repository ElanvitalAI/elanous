// INDIVIDUAL-HOST-FAULT. S: a stalled train checks its cars one by one. Q: on 12-23 #52024 (one evidence file) was called red while its own ledger row said
// «host fault, not measured», and it got a repair goal: whose red is it? A: the host's. The car waits for another measurement and never lands on this one.
// Observation: the attempt row and the reason in the queue. Decision: `infra` of the shard. Recovery: measured again; a red of its own still goes to repair.
// Real: the individual lane, the two-part check, the shard's judgement of its output and the shipped policy. Fake: the hosts and the merge.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ShardResult } from '../../../land-graph/train/body.js';
import { fastParts } from '../../../land-graph/train/fast-parts.js';
import { individualLane } from '../../../land-graph/train/individual.js';
import { finishShard, livePaths } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import type { SimWorldScenario } from '../types.js';

const FAILED = 'TSC_PREFLIGHT result=failed main=m head=h\n';
const OUT = {
  green: { rc: 0, out: 'TSC_PREFLIGHT result=passed' },
  hostLost: { rc: 1, out: `ssh: Connection reset by peer\n${FAILED}` },
  ownTest: { rc: 1, out: `TSC_ERR FOCUSED_NEW src/own.test.ts > says yes\n${FAILED}` },
  ownType: { rc: 1, out: `TSC_ERR src/own.ts(1,1): error TS2322: x\n${FAILED}` },
};
const CARS: Record<number, { gates: keyof typeof OUT; types: keyof typeof OUT }> = {
  1: { gates: 'hostLost', types: 'green' }, 2: { gates: 'ownTest', types: 'green' }, 3: { gates: 'hostLost', types: 'ownType' }, 4: { gates: 'green', types: 'green' },
};

export async function hostFaultProof(root: string) {
  const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
  mkdirSync(root, { recursive: true });
  const paths = { ...livePaths(), stateRoot: root, ledgerFile: join(root, 'train.jsonl') };
  const cars = Object.keys(CARS).map(Number).map((pr): Car => {
    const head = pr.toString(16).padStart(40, 'a'), receipt = join(root, 'PREGATE-GREEN', `${pr}-${head.slice(0, 12)}-sim`);
    mkdirSync(receipt, { recursive: true }); writeFileSync(join(receipt, 'receipt.json'), JSON.stringify({ pr, head, status: 'GATES_PASS_REVIEW_REQUIRED' }));
    return { pr, head, receipt, files: [`src/part-${pr}.ts`], changedLines: 1, priorRefusals: 0 };
  });
  const landed: number[] = [], repairs: number[] = [], start = Date.UTC(2026, 11, 23);
  const lane = individualLane({
    ledger: () => {}, now: () => start + 3_600_000, history: () => [{ at: new Date(start).toISOString(), event: 'train.landed' }], main: async () => 'm',
    build: async (_base, own) => ({ merged: [...own], conflicts: [], commit: `m+${own[0]!.pr}` }),
    fast: { cut: () => false, async post() {},
      check: (_commit, main, own) => {
        const shard = async (kind: 'gates' | 'tsc', said: keyof typeof OUT): Promise<ShardResult> => finishShard(paths, kind, { host: 'sim-host', spot: false }, 'sim-host', own, false, 60_000, 1, OUT[said], { main, fast: true, policy });
        const c = CARS[own[0]!.pr]!;
        return fastParts({ gates: () => shard('gates', c.gates), types: () => shard('tsc', c.types), now: Date.now }, new Set(), 60_000);
      } },
    verifyReceipt: async c => ({ reviewRequired: false, receipt: c.receipt, head: c.head }),
    async land(c) { landed.push(c.pr); return { landed: true, detail: 'merged' }; },
  }, root);
  const ready = lane.select(cars, policy);
  const r = await lane.runner(c => { repairs.push(c.pr); return true; })!(ready, { pickPolicy: policy } as never);
  return { ready: ready.length, landed, repairs, again: r.sentBack.map(b => `${b.pr} ${b.why.startsWith('host fault, not measured')} ${b.park?.backoff === true}`) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INDIVIDUAL-HOST-FAULT', title: 'A car whose check failed by the host is measured again; one with a red of its own goes to repair, also when the host failed beside it',
  async run(ctx) {
    const r = await hostFaultProof(join(ctx.universeRoot, 'host-fault')), want: typeof r = { ready: 4, landed: [4], repairs: [2, 3], again: ['1 true true'] };
    ctx.recorder.event('individual.host-fault', r);
    return JSON.stringify(r) === JSON.stringify(want) ? { ok: true as const } : { ok: false as const, reason: 'a host fault was called the red of a car, or a red landed', diff: JSON.stringify({ r, want }) };
  },
}];
