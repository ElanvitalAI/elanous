// Exercise the judge and its real review ledger with synthetic PR and review events.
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
import type { SimWorldScenario } from '../types.js';

const id = 'MISSION-AGENT-GROK';
const scene = 'MISSION-AGENT-GROK';
const pr = 48499;
const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const proof = { kind: 'sim', ref: 'supervisors/MISSION-AGENT-GROK', status: 'exists' } as const;
const contract: GoalContract = {
  contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'Grok mission completes using its subscription login', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'Missing subscription login', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'Run the mission using a fake child', proof }],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-UP-OTHER-0-4-21',
  title: 'Judge refuses missing review evidence and signs after a same-head review',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'judge');
      let cell: CellIn = { id, title: id, status: 'yellow', owner: 'SIM', evidence: '#48499 merged', doneCriterion: 'Grok mission completes using its subscription login', contract };
      const io = liveReviewIo(root);
      if (!io) throw new Error('Review ledger policy unavailable');
      const summaries = [1, 2, 3, 4, 5].map(seed => ({ runId: `48499-aaaaaaaaaaaa-s${seed}-${scene}`, summary: { scenarios: ['legacy', 'graph'].map(engine => ({ world: 'supervisors', scenario: scene, engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) } })) as unknown as SimSummaryIn[];
      const facts = () => new Map<number, PrFacts>([[pr, {
        pr, merged: true, landedHead: head, files: ['src/agent-mission/mission-out.ts'], securityFindings: [],
        binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
        receipt: { head, dir: 'PREGATE-GREEN/48499-aaaaaaaaaaaa-sim', focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 },
        ...contractReviewAtLanded(root, pr, head),
      }]]);
      const ports: ButlerPorts = {
        memory: fileMemory(root), merged: new Set([pr]), readCell: () => cell, freshFacts: facts,
        simSummaries: () => summaries, simSourceAt: (_head, path) => readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8'),
        judgeCriterion: async input => {
          const source = input.evidence.find(evidence => evidence.id === 'SCENE')?.text ?? '';
          const checkLine = source.split(/\r?\n/u).map(line => line.trim()).find(line => line.includes('return fail('));
          if (!checkLine) throw new Error('the landed MISSION-AGENT-GROK scene has no executable check line');
          return {
            trusted: true,
            policyVersion: 'sim',
            requirements: input.requirements.map(req => ({ id: req.id, classification: 'must' as const, fulfilled: true, reason: checkLine, evidenceIds: ['SCENE'] })),
          };
        },
        doorHoldMs: 0,
        sign: (_id, evidence, _expected, actor) => { cell = { ...cell, status: 'green', evidence, updatedBy: actor.decidedBy }; },
        expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
      };
      const tick = (time: string) => runTick({ now: new Date(time), version: '0.4.21', cells: [cell], prFacts: facts(), holds: [], blocks: [], hands: [] }, ports);
      const before = await tick('2026-12-20T00:00:00Z');
      const why = before.signRefused[0]?.why ?? '';
      const code = refusalCode(loadJudgeStandards()?.signRefusal, why);
      if (before.signed.length !== 0 || cell.status !== 'yellow' || code !== 'other' || !why.includes('review_core'))
        throw new Error(`missing review must refuse as other: ${JSON.stringify({ before, code })}`);
      if (code !== 'other') throw new Error(`expected code:other, observed ${code}`);
      // The synthetic code:other event is deliberately repeated while the cell stays yellow: the old scene only exercised one refusal.
      const repeated = [
        await tick('2026-12-20T00:00:30Z'),
        await tick('2026-12-20T00:00:45Z'),
      ];
      for (const [index, report] of repeated.entries()) {
        const repeatedWhy = report.signRefused[0]?.why ?? '';
        const repeatedCode = refusalCode(loadJudgeStandards()?.signRefusal, repeatedWhy);
        if (report.signed.length !== 0 || report.signRefused.length !== 1 || cell.status !== 'yellow' || repeatedCode !== 'other' || !repeatedWhy.includes('review_core'))
          throw new Error(`repeated code:other event ${index + 2} must refuse without resolving the cell: ${JSON.stringify({ report, repeatedCode })}`);
      }
      const model = resourceFacts().review.primary;
      const recorded = recordReviewResult(io, { pr, head, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: model, model, reviewed: true, verdict: 'pass', securityFindings: [], findings: [] }, new Date('2026-12-20T00:01:00Z'));
      if (!recorded.ok) throw new Error(`review not recorded: ${JSON.stringify(recorded)}`);
      const after = await tick('2026-12-20T00:02:00Z');
      const signedCell: CellIn = ports.readCell(id)!;
      if (after.signed.join(',') !== 'MISSION-AGENT-GROK' || signedCell.status !== 'green' || signedCell.updatedBy !== 'JUDGE-BUTLER')
        throw new Error(`same-head review must allow signature: ${JSON.stringify(after)}`);
      const again = await tick('2026-12-20T00:03:00Z');
      if (again.signed.length || again.signRefused.length) throw new Error(`completed cell must not be judged again: ${JSON.stringify(again)}`);
      ctx.recorder.event('review-evidence', {
        code,
        before: why,
        repeated: repeated.map(report => ({ refused: report.signRefused.length, code: refusalCode(loadJudgeStandards()?.signRefusal, report.signRefused[0]?.why ?? '') })),
        after: after.signed,
        again: again.signed,
      });
      return { ok: true };
    } catch (e) { return { ok: false, reason: String(e), diff: String(e) }; }
  },
}];
