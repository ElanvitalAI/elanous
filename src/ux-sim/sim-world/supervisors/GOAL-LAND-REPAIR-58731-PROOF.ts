// GOAL-LAND-REPAIR-58731-PROOF — PR #58731 keeps both overload behaviours, clears proofOnly, and lands on a same-head green receipt.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { landOwned } from '../../../land-graph/train/system-share.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as overloadScenarios } from '../ops/promise-kept-hq-overload-cause-unknown.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PR = 58731;
const OLD_HEAD = '0a7788d9cde83d71de46b80567a717899d70e254';
const CELL = 'SCENE-OVERLOAD-SAYS-NOTHING-UNSEEN';
const CHANGED_FILES = [
  { path: 'src/ux-sim/sim-world/ops/promise-kept-hq-overload-cause-unknown.ts', removed: '0' },
];
const REPAIRED_BODY = [
  `칸: ${CELL}`,
  '',
  'Changes: tests only — `origin/main` (`src/kit/op-mandate/index.ts`) already emits `unobserved: 0` on measured-cpu overload orders; this PR adds the missing second-look literal `unobserved: 0` assertion to `src/ux-sim/sim-world/ops/promise-kept-hq-overload-cause-unknown.ts`.',
].join('\n');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58731-PROOF',
  title: 'PR #58731 keeps both overload behaviours, clears proofOnly, and lands on a same-head green receipt',
  async run(ctx) {
    // The history of the old pull request is not asked for: a landing squashes it, so main never holds that commit.
    const gitHead = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { stdout: 'pipe', stderr: 'pipe' });
    assert.equal(gitHead.exitCode, 0, gitHead.stderr.toString());
    const head = gitHead.stdout.toString().trim();
    assert.match(head, /^[0-9a-f]{40}$/);

    // C1: verify proofOnly refuses without Changes: tests only and clears with it
    const policy = parseLandTrainPolicy(readFileSync(join(REPO, 'graphs/policies/land-train.yaml'), 'utf8'));
    const baseFacts: ProofFacts = {
      ...policy.proofOnly!,
      kinds: policy.systemLands!.kinds,
      body: `칸: ${CELL}`,
      names: [CELL],
      cells: [{ id: CELL, kind: 'code', owner: 'OP' }],
    };
    const repairedFacts: ProofFacts = { ...baseFacts, body: REPAIRED_BODY };
    const refused = proofOnly(CHANGED_FILES, baseFacts);
    const expectedRefusal = `proof only: ${CELL} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;
    if (!refused || refused.cell !== CELL || refused.reason !== expectedRefusal) {
      return simWorldFailure(JSON.stringify(refused), 'the un-annotated scene-only PR must remain refused');
    }
    if (proofOnly(CHANGED_FILES, repairedFacts) !== null) {
      return simWorldFailure('proofOnly still refused PR #58731 with Changes: tests only', 'Changes: tests only declaration must clear proofOnly');
    }

    // C1: verify overload scene keeps both unobserved=0 and unobserved=1 behaviours on merged head
    const overload = await overloadScenarios[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'overload') });
    if (!overload.ok) {
      return simWorldFailure(overload.diff ?? 'overload scene failed', 'PROMISE-KEPT-HQ-OVERLOAD-CAUSE-UNKNOWN must remain green');
    }

    // C1: verify landOwned refuses old body and lands repaired body once
    let landCalls = 0;
    const oldLand = await landOwned(
      {
        ledger: () => {}, systemSharePct: () => 100, unnamedKinds: () => [], landsLeft: () => 1,
        headVerdict: () => 'green', proofOnly: () => proofOnly(CHANGED_FILES, baseFacts),
        land: async () => { landCalls++; return { landed: true, detail: 'merged' }; },
      },
      { pr: PR, head: OLD_HEAD } as never,
      { checks: 'fast', head: OLD_HEAD } as never,
    );
    const repairedLand = await landOwned(
      {
        ledger: () => {}, systemSharePct: () => 100, unnamedKinds: () => [], landsLeft: () => 1,
        headVerdict: () => 'green', proofOnly: () => proofOnly(CHANGED_FILES, repairedFacts),
        land: async () => { landCalls++; return { landed: true, detail: 'merged' }; },
      },
      { pr: PR, head } as never,
      { checks: 'fast', head } as never,
    );
    if (oldLand.landed || !oldLand.detail.startsWith('proof only:') || !repairedLand.landed || landCalls !== 1) {
      return simWorldFailure(JSON.stringify({ oldLand, repairedLand, landCalls }), 'only the repaired PR #58731 clears the land door');
    }

    // E1 & U1: verify land tick refuses conflict/pregate-red/stale-head and lands same-head green receipt
    const pr: PrInfo = {
      number: PR, head, base: 'main', draft: false, state: 'OPEN',
      title: 'fix(sim): require explicit unobserved zero (SCENE-OVERLOAD-SAYS-NOTHING-UNSEEN)',
      author: 'fixture', files: CHANGED_FILES.map(f => f.path),
    };
    const green: Receipt = {
      head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture',
      focused: ['src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-58731-PROOF.sim.test.ts'],
    };
    const cases: Array<{ name: string; receipt: Receipt | null; older: string | null; action: string; cls: string | undefined }> = [
      { name: 'conflict', receipt: { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, older: null, action: 'refuse', cls: 'merge-conflict' },
      { name: 'changed-tsc', receipt: { ...green, red: { failed: [{ name: 'changed-tsc', exit: 1 }] } }, older: null, action: 'refuse', cls: 'pregate-red' },
      { name: 'stale', receipt: null, older: OLD_HEAD, action: 'refuse', cls: 'stale-head' },
      { name: 'green', receipt: green, older: null, action: 'land', cls: undefined },
    ];
    for (const row of cases) {
      const reads: Array<[number, string]> = [];
      const deps: LandDeps = {
        now: () => new Date('2026-12-28T09:00:00Z'), stateRoot: join(ctx.universeRoot, 'land', row.name),
        mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => { reads.push([number, wanted]); return number === PR && wanted === head ? row.receipt : null; },
        olderReceiptHead: () => row.older, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { throw new Error('Dry simulation must not land a PR'); }, post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      const decision = result.decisions.find(d => d.pr === PR);
      assert.equal(result.error, undefined);
      assert.ok(reads.some(([number, wanted]) => number === PR && wanted === head));
      assert.equal(decision?.action, row.action, row.name);
      assert.equal(decision?.cls, row.cls, row.name);
      ctx.recorder.event('land.repair.58731', { case: row.name, action: decision?.action, cls: decision?.cls ?? null });
    }

    return { ok: true, summary: 'PR #58731 keeps both overload behaviours, clears proofOnly, and lands on a same-head green receipt' };
  },
}];
