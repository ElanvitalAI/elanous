import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { loadReviewerContext, renderReviewerContextStatus } from '../../../agent-substrate/self-review-context.js';
import { buildReviewPrompt } from '../../../agent-substrate/pr-reviewer.js';
import type { SimWorldScenario } from '../types.js';

const truncationScenario: SimWorldScenario = {
  id: 'REVIEW-CONTEXT-TRUNCATION',
  title: 'Context truncation does not turn successful file reads into missing',
  run: async (ctx) => {
    const { fixtures } = parse(readFileSync(new URL('../../worlds/packs/supervisors/REVIEW-CONTEXT-TRUNCATION.yaml', import.meta.url), 'utf8')) as { fixtures: { chars: number; path: string } };
    const hiddenEvidence = 'export const reviewEvidence = true;';
    const padding = 'x'.repeat(fixtures.chars);
    const loaded = loadReviewerContext({ context: [fixtures.path] }, () => ({
      kind: 'ok',
      contents: `${padding}\n${hiddenEvidence}\n${padding}`,
    }));
    const prompt = buildReviewPrompt({ prDiff: 'diff', phaseIntent: 'review', reviewerContext: loaded.items });
    const omitted = prompt.includes(`### ${fixtures.path}\n`) && !prompt.includes(hiddenEvidence);
    const warning = prompt.includes('Reviewer context is incomplete')
      && prompt.includes('Do not infer that a file or implementation is missing');
    const status = renderReviewerContextStatus(loaded);
    const missing = loaded.failed.length;
    ctx.recorder.event('review-context-truncation', { missing, omitted, warning });
    return omitted && warning && missing === 0 && status.includes('unseen context is unverified')
      ? { ok: true }
      : { ok: false, diff: `Expected omitted=true, warning=true and missing=0. Observed omitted=${omitted}, warning=${warning}, missing=${missing}. ${status}` };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  truncationScenario,
  { ...truncationScenario, id: 'GOAL-LAND-REPAIR-45790-PROOF' },
];
