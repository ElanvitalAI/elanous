// Done-when: shipped bodies dispatch through their configured doors, review
// judges a verified handoff, and the child harness reports why publication failed.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { plainReview } from '../../../../scripts/graph-units/verbs/plain-dir.js';
import { createBodyHandler } from '../../../graph-runner/body-handler.js';
import { loadHeteroBodyContract, parseHandoffReference } from '../../../kit/hetero-body/contract.js';
import { childWorkGraphPublicationRefusal, timeoutPartialHandoff } from '../fleet/child-work-graph.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';
import { bodyParity } from './body-parity.js';

async function reviewHandoff(ctx: SimWorldScenarioContext) {
  const contract = loadHeteroBodyContract();
  const body = Object.keys(contract.doors).find((name) => contract.doors[name] === 'native');
  if (!body) return { ok: false, reason: 'No native door in the body contract', observed: {} };
  const draftNode = 'draft';
  const workdir = join(ctx.universeRoot, draftNode);
  mkdirSync(workdir);
  const artifacts = join(ctx.universeRoot, 'artifacts');
  const ask = 'Check the brief for supporting evidence';
  const contents = '# Brief\n';
  const handler = createBodyHandler({ installed: () => true, doors: {
    native: async (request) => {
      writeFileSync(join(request.workdir, 'brief.md'), contents);
      return { ended: 'ok', text: 'Draft written' };
    },
  } });
  const draft = await handler({
    graphId: ctx.scenarioId, runId: 'fixture', nodeId: draftNode,
    input: { body, ask, context: { workdir, artifacts } }, outputs: {},
  });
  const receipt = draft.result as Record<string, unknown> | undefined;
  const ref = parseHandoffReference(receipt?.handoff_ref);
  if (draft.outcome !== 'done' || !ref) {
    return { ok: false, reason: 'Draft did not publish a handoff', observed: { outcome: draft.outcome, evidence: draft.evidence } };
  }
  // A later edit in the source folder must not change the review input.
  writeFileSync(join(workdir, 'brief.md'), 'Unpublished edit\n');
  const reviewContext = { input: { context: { workdir, artifacts, handoff_in: ref.manifestPath, handoff_ref: ref } }, outputs: {} };
  const fix = 'Cite the source';
  const trials = [
    { reply: '{"verdict":"pass","must-fix":[]}', outcome: 'pass', reviewed: true, fixes: [] },
    { reply: JSON.stringify({ verdict: 'fail', 'must-fix': [fix] }), outcome: 'fail', reviewed: true, fixes: [fix] },
    { reply: 'Review interrupted', outcome: 'needs-human', reviewed: false, fixes: [] },
  ];
  for (const trial of trials) {
    let sawPublishedCopy = false;
    const verdict = await plainReview(reviewContext, ask, { brain: async (_prompt, cwd) => {
      sawPublishedCopy = readFileSync(join(cwd, 'brief.md'), 'utf8') === contents;
      return { ok: true, reply: trial.reply };
    } });
    ctx.recorder.event('body.review.verdict', { ...verdict, sawPublishedCopy });
    if (!sawPublishedCopy || verdict.outcome !== trial.outcome || verdict.verdict !== trial.outcome
      || verdict.reviewed !== trial.reviewed || JSON.stringify(verdict['must-fix']) !== JSON.stringify(trial.fixes)
      || (!trial.reviewed && verdict['failure-reason'] !== 'no verdict line')) {
      return { ok: false, reason: `Review did not produce the expected ${trial.outcome} verdict`, observed: verdict };
    }
  }
  return { ok: true, observed: { reviewedCases: trials.length } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HETERO-M2-BODY-ADAPTER-4',
  title: 'Body dispatch, review verdicts and child-harness failure receipts',
  async run(ctx) {
    const checks = [
      ['dispatch', bodyParity],
      ['review', () => reviewHandoff(ctx)],
      ['child-publication-refusal', childWorkGraphPublicationRefusal],
      ['child-timeout', timeoutPartialHandoff],
    ] as const;
    for (const [step, check] of checks) {
      ctx.recorder.step(step);
      const result = await check();
      ctx.recorder.event(`body.adapter.${step}`, result.observed);
      if (!result.ok) return { ok: false, diff: `${step}: ${result.reason}` };
    }
    return { ok: true };
  },
}];
