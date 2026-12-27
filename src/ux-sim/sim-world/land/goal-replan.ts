// GOAL-REPLAN (내부 문서 `GOAL-CONTRACT` §4.5) — scenario suite exercising mechanical contract comparison,
// second-look approval, concurrent revision retry, no-answer fallback, proof gate enforcement, and budget limits.
import assert from 'node:assert/strict';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { checkReplanBudget, compareContracts, parseLearnedFacts } from '../../../kit/goal-contract/replan.js';
import { goalFlow, loadFlowPolicy, type FlowAnswer, type FlowGate, type FlowPorts, type FlowRow } from '../../../land-graph/goal-flow/index.js';
import { verifyContractProofs } from '../../../land-graph/goal-flow/proofs.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export function baseContract(overrides: Partial<GoalContract> = {}): GoalContract {
  return {
    contract: 'goal-contract@1',
    sim: { device: 'supervisors', status: 'exists' },
    core: [
      {
        id: 'C1',
        claim: 'A refusal can change the goal',
        security4: 'none',
        proof: { kind: 'sim', ref: 'supervisors/GOAL-REPLAN-CORE', status: 'new' },
      },
    ],
    edges: [
      {
        id: 'E1',
        case: 'Concurrent contract write retries once',
        expect: 'fixed',
        proof: { kind: 'test', ref: 'src/ux-sim/sim-world/land/goal-replan.test.ts', status: 'new' },
      },
    ],
    universe: [
      {
        id: 'U1',
        universe: 'test',
        event: 'Exercise GOAL-REPLAN in a synthetic scene',
        proof: { kind: 'synthetic', ref: 'eln sim run supervisors/REBUILD-PR-51757-PROOF', status: 'new' },
      },
    ],
    proof_budget: { scenes_max: 2, seeds: 2 },
    ...overrides,
  };
}

export async function runGoalReplanWalk(opts: {
  initialContract: GoalContract;
  draftedContract?: GoalContract;
  draftKind?: 'changed' | 'keep' | 'split' | 'person';
  secondLookVerdict?: { ok: true; brain: string; why?: string } | { ok: false; noAnswer?: boolean; brain?: string; why: string };
  staleOnce?: boolean;
  failGate?: FlowGate;
  failCode?: string;
  failWhy?: string;
  passedProofsOnHead?: (head: string) => Set<string>;
}) {
  let clock = 1_000_000;
  let headNum = 1;
  let contract = opts.initialContract;
  let rev = 1;
  let staleRemaining = opts.staleOnce ? 1 : 0;
  let failedOnce = false;
  const rows: FlowRow[] = [];
  const headStr = () => String(headNum).repeat(40);

  const ports: FlowPorts = {
    implemented: async () => 42,
    headOf: async () => headStr(),
    gate: async (name) => {
      if (opts.failGate === name && !failedOnce) {
        failedOnce = true;
        return { ok: false, code: opts.failCode ?? 'review-fail', why: opts.failWhy ?? 'refused by gate' };
      }
      return { ok: true, evidence: `${name} ok` };
    },
    proofs: async (work) => {
      const passed = opts.passedProofsOnHead?.(work.head);
      if (!passed) return { ok: true, evidence: 'all proofs pass' };
      return verifyContractProofs(contract, work.head, {
        checkSimScene: async ref => (passed.has(ref) ? { status: 'pass' } : { status: 'fail', why: `missing sim ${ref}` }),
        checkTestFile: async ref => (passed.has(ref) ? { status: 'pass' } : { status: 'fail', why: `missing test ${ref}` }),
      });
    },
    replanDraft: async () => {
      const kind = opts.draftKind ?? 'changed';
      if (kind !== 'changed') return { kind, why: `drafted ${kind}` } as never;
      return {
        kind: 'changed',
        before: contract,
        after: opts.draftedContract ?? contract,
        readRev: rev,
        why: 'discovered missing edge in implementation',
        draftBrain: 'codex-draft',
      };
    },
    secondLook: async () => opts.secondLookVerdict ?? { ok: true, brain: 'claude-reviewer', why: 'scope preserved' },
    writeContract: async ({ after, expectedRev }) => {
      if (staleRemaining > 0) {
        staleRemaining--;
        rev++;
        return { ok: false, stale: true, currentRev: rev, why: `expected rev ${expectedRev}, got ${rev}` };
      }
      if (expectedRev !== rev) return { ok: false, stale: true, currentRev: rev, why: 'revision mismatch' };
      contract = after;
      rev++;
      return { ok: true, rev };
    },
    repair: async () => {
      headNum++;
      return null;
    },
    seats: async () => {},
    landed: async () => ({ ok: true, landed: false, evidence: 'shadow' }),
    confirm: async () => ({ ok: true, evidence: 'confirmed' }),
    rows: () => rows,
    record: r => { rows.push(r); },
    now: () => clock,
    sleep: async ms => { clock += ms; },
  };

  const flow = goalFlow(ports, loadFlowPolicy(), true);
  const graphPath = join(process.cwd(), 'graphs/goal-flow/goal-to-main.yaml');
  const run = await runGraph(graphPath, {
    input: {},
    quiet: true,
    deps: { inProcessHandlers: flow.handlers, dispatchGraphSubscription: flow.subscribe },
  });
  return { end: run.path.at(-1), status: run.status, rows, contract, rev };
}

const scene = (id: string, title: string, fn: () => Promise<void>): SimWorldScenario => ({
  id,
  title,
  async run() {
    try { await fn(); return { ok: true as const }; }
    catch (err) { return { ok: false as const, reason: 'goal-replan assertion failed', diff: String(err) }; }
  },
});

export const simWorldScenarios: SimWorldScenario[] = [
  scene('GOAL-REPLAN-WEAKENED-PROOF-TO-TC', 'A draft that weakens verification is routed to TC mechanically', async () => {
    const before = baseContract();
    const after = baseContract({
      edges: [{ id: 'E1', case: 'Concurrent contract write retries once', expect: 'pinned', proof: { kind: 'test', ref: 'src/ux-sim/sim-world/land/goal-replan.test.ts', status: 'new' } }],
    });
    const cmp = compareContracts(before, after);
    assert.equal(cmp.authority, 'tc');
    const r = await runGoalReplanWalk({ initialContract: before, draftedContract: after, failGate: 'review' });
    assert.equal(r.end, 'person');
    assert.equal(r.rev, 1);
  }),
  scene('GOAL-REPLAN-CONCURRENT-RETRY', 'Concurrent contract modification rejects stale write and retries once on fresh revision', async () => {
    const before = baseContract();
    const after = baseContract({
      edges: [
        ...before.edges,
        { id: 'E2', case: 'Added edge after refusal', expect: 'fixed', proof: { kind: 'sim', ref: 'supervisors/REBUILD-PR-51757-PROOF', status: 'new' } },
      ],
    });
    const r = await runGoalReplanWalk({ initialContract: before, draftedContract: after, failGate: 'review', staleOnce: true });
    assert.equal(r.end, 'shadow');
    assert.equal(r.rev, 3);
    assert.equal(r.contract.edges.length, 2);
  }),
  scene('GOAL-REPLAN-NO-ANSWER-KEEPS-OLD', 'When second-look brain gives no answer, old contract is kept and repair continues', async () => {
    const before = baseContract();
    const after = baseContract({
      edges: [
        ...before.edges,
        { id: 'E2', case: 'Added edge after refusal', expect: 'fixed', proof: { kind: 'sim', ref: 'supervisors/REBUILD-PR-51757-PROOF', status: 'new' } },
      ],
    });
    const r = await runGoalReplanWalk({
      initialContract: before,
      draftedContract: after,
      failGate: 'review',
      secondLookVerdict: { ok: false, noAnswer: true, why: 'timeout' },
    });
    assert.equal(r.end, 'shadow');
    assert.equal(r.rev, 1);
    assert.equal(r.contract.edges.length, 1);
    const sl = r.rows.find(x => x.node === 'second-look');
    assert.equal(sl?.outcome, 'keep');
  }),
  scene('GOAL-REPLAN-OLD-PR-PROOF-GATE', 'A PR missing a newly added contract proof fails proofs gate with proof-fail', async () => {
    const before = baseContract();
    const after = baseContract({
      edges: [
        ...before.edges,
        { id: 'E2', case: 'Added edge after refusal', expect: 'fixed', proof: { kind: 'sim', ref: 'supervisors/NEW-PROOF', status: 'new' } },
      ],
    });
    const r = await runGoalReplanWalk({
      initialContract: before,
      draftedContract: after,
      failGate: 'review',
      passedProofsOnHead: (head) => new Set(
        head.startsWith('1')
          ? ['supervisors/GOAL-REPLAN-CORE', 'src/ux-sim/sim-world/land/goal-replan.test.ts']
          : ['supervisors/GOAL-REPLAN-CORE', 'src/ux-sim/sim-world/land/goal-replan.test.ts', 'supervisors/NEW-PROOF'],
      ),
    });
    assert.equal(r.end, 'shadow');
    assert.equal(r.rev, 2);
  }),
  scene('GOAL-REPLAN-BUDGET-AND-FACTS', 'Replan budget escalates on max_replans or same_reason_split, and learned facts drop ungrounded rows', async () => {
    assert.equal(checkReplanBudget({ replanCount: 2, sameReasonCount: 1 }).action, 'person');
    assert.equal(checkReplanBudget({ replanCount: 1, sameReasonCount: 2 }).action, 'split');
    assert.equal(checkReplanBudget({ replanCount: 1, sameReasonCount: 1 }).action, 'allow');
    const facts = parseLearnedFacts({
      facts: [
        { plan: 'a', actual: 'b', evidence: 'src/x.ts:10' },
        { plan: 'a', actual: 'b', evidence: '   ' },
        { plan: 'a', actual: 'b' },
      ],
    });
    assert.equal(facts.length, 1);
    assert.equal(facts[0]!.evidence, 'src/x.ts:10');
  }),
];
