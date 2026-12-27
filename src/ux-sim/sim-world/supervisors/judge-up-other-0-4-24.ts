// Reproduce code:other on SCENE-AUTHOR-6C6BAC9EA74BA7924BFDFAB8 via src/judge-butler/body.ts
// and verify the upstream review-ledger producer prevents recurrence while retaining the sign check.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { contractReviewAtLanded } from '../../../kit/requirement-judge/contract-review.js';
import { refusalCode } from '../../../kit/judge-standards/sign-orders.js';
import { loadJudgeStandards } from '../../../kit/judge-standards/index.js';
import { recordReviewResult } from '../../../kit/stage-ledger/review.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import type { SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'SCENE-AUTHOR-6C6BAC9EA74BA7924BFDFAB8';
const scene = 'JUDGE-UP-OTHER-0-4-21';
const pr = 49101;
const head = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const proof = { kind: 'sim', ref: `supervisors/${scene}`, status: 'exists' } as const;
const contract: GoalContract = {
  contract: 'goal-contract@1',
  goal: id,
  sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'Author supervisors/JUDGE-UP-OTHER-0-4-21 and sign when review evidence is present', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'Missing review evidence must still refuse as code:other', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'Inject synthetic PR and review ledger events into runTick', proof }],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-UP-OTHER-0-4-24',
  title: 'Reproduce code:other on SCENE-AUTHOR-6C6BAC9EA74BA7924BFDFAB8 and verify upstream fix prevents recurrence',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'judge');
      let cell: CellIn = {
        id,
        title: `Author ${proof.ref} for ${id}`,
        status: 'yellow',
        owner: 'OP',
        evidence: `#${pr} merged`,
        doneCriterion: `Reproduce other on ${id} and verify the upstream fix prevents recurrence`,
        contract,
      };
      const io = liveReviewIo(root);
      if (!io) throw new Error('Review ledger policy unavailable');
      const summaries = [1, 2, 3, 4, 5].map(seed => ({
        runId: `${pr}-${head.slice(0, 12)}-s${seed}-${scene}`,
        summary: {
          scenarios: ['legacy', 'graph'].map(engine => ({
            world: 'supervisors',
            scenario: scene,
            engine,
            seed,
            expected: 'green',
            actual: 'pass',
            verdict: 'pass',
            diffFirstLine: null,
            observedReason: null,
            dir: 'd',
            wallMs: 1,
          })),
        },
      })) as unknown as SimSummaryIn[];
      const facts = () => new Map<number, PrFacts>([[pr, {
        pr,
        merged: true,
        landedHead: head,
        files: [`src/ux-sim/sim-world/supervisors/judge-up-other-0-4-21.ts`],
        securityFindings: [],
        binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
        receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-sim`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 },
        ...contractReviewAtLanded(root, pr, head),
      }]]);
      const ports: ButlerPorts = {
        memory: fileMemory(root),
        merged: new Set([pr]),
        readCell: () => cell,
        freshFacts: facts,
        simSummaries: () => summaries,
        simSourceAt: (_head, path) => readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8'),
        judgeCriterion: async input => ({
          trusted: true,
          policyVersion: 'sim',
          requirements: input.requirements.map(req => ({
            id: req.id,
            classification: 'must',
            fulfilled: true,
            reason: 'if (before.signed.length !== 0 || cell.status !== \'yellow\' || code !== \'other\' || !why.includes(\'review_core\'))',
            evidenceIds: ['SCENE'],
          })),
        }),
        doorHoldMs: 0,
        sign: (_id, evidence, _expected, actor) => {
          cell = { ...cell, status: 'green', evidence, updatedBy: actor.decidedBy };
        },
        expireHolds: () => [],
        post: () => null,
        answerHand: () => null,
        escalateHand: () => null,
      };
      const tick = (time: string) => runTick({ now: new Date(time), version: '0.4.24', cells: [cell], prFacts: facts(), holds: [], blocks: [], hands: [] }, ports);

      // C1 (before) & E1: missing same-head review refuses as code:other while retaining the sign check.
      const before = await tick('2026-12-24T00:00:00Z');
      const why = before.signRefused[0]?.why ?? '';
      const code = refusalCode(loadJudgeStandards()?.signRefusal, why);
      if (before.signed.length !== 0 || cell.status !== 'yellow' || code !== 'other' || !why.includes('review_core')) {
        return simWorldFailure(JSON.stringify({ before, code }), `expected code:other refusal for ${id}, got ${JSON.stringify({ before, code })}`);
      }

      // C1 (after) & U1: upstream review-ledger producer records same-head review; runTick signs green.
      const model = resourceFacts().review.primary;
      const recorded = recordReviewResult(io, {
        pr,
        head,
        actor: 'REVIEW-LOOP',
        via: 'review-loop',
        reviewer: model,
        model,
        reviewed: true,
        verdict: 'pass',
        securityFindings: [],
        findings: [],
      }, new Date('2026-12-24T00:01:00Z'));
      if (!recorded.ok) {
        return simWorldFailure(JSON.stringify(recorded), `review not recorded: ${JSON.stringify(recorded)}`);
      }

      const after = await tick('2026-12-24T00:02:00Z');
      const signedCell: CellIn = ports.readCell(id)!;
      if (after.signed.join(',') !== id || signedCell.status !== 'green' || signedCell.updatedBy !== 'JUDGE-BUTLER') {
        return simWorldFailure(JSON.stringify(after), `same-head review must allow signature for ${id}: ${JSON.stringify(after)}`);
      }

      // E1: completed cell must not be judged or refused again on subsequent ticks.
      const again = await tick('2026-12-24T00:03:00Z');
      if (again.signed.length !== 0 || again.signRefused.length !== 0) {
        return simWorldFailure(JSON.stringify(again), `completed cell must not be judged again: ${JSON.stringify(again)}`);
      }

      ctx.recorder.event('judge-up-other-0-4-24', { cell: id, code, before: why, after: after.signed, again: again.signed });
      return { ok: true };
    } catch (e) {
      return simWorldFailure(String(e), String(e));
    }
  },
}];
