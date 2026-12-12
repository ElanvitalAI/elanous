import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  assessSimEvidence, loadSimEvidencePolicy, publishSimReceipt, readSimSummaries,
} from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-SIM-EVIDENCE-00B853',
  title: 'The judge reads and binds a published simulation receipt within the test universe',
  async run(ctx) {
    const root = ctx.universeRoot;
    const policy = { ...loadSimEvidencePolicy(), roots: [root], publish: { root, host: null } };
    const pr = ctx.seed;
    const head = 'a'.repeat(40);
    const runId = policy.runIdBinding.replace('{pr}', String(pr)).replace('{head12}', head.slice(0, 12));
    const fixture = join(root, 'synthetic-summary.json');
    const scenarios = Array.from({ length: policy.minSeeds }, (_, offset) =>
      policy.engines.map(engine => ({
        world: 'supervisors', scenario: ctx.scenarioId, seed: ctx.seed + offset,
        engine, verdict: 'pass',
      }))).flat();
    writeFileSync(fixture, JSON.stringify({ schema: 'sim-world.summary/1', scenarios }));
    publishSimReceipt(fixture, runId, policy);
    const summaries = readSimSummaries(policy);
    const input = {
      cellId: ctx.scenarioId, criterion: ctx.scenarioId, e4Line: null, prs: [{ pr, head }],
      requiredScenes: [`supervisors/${ctx.scenarioId}`],
    };
    const assess = (candidate: typeof input) => assessSimEvidence(candidate, { policy, summaries });
    const bound = assess(input);
    const foreign = assess({ ...input, prs: [{ pr, head: 'b'.repeat(40) }] });
    const unrelated = assess({ ...input, requiredScenes: [] });
    const observed = { bound: bound.need, foreign: foreign.need, unrelated: unrelated.need };
    ctx.recorder.event('sim-evidence.receipt-assessed', observed);
    if (bound.need !== 'met' || bound.rows[0]?.id !== `SIM-${ctx.scenarioId}` ||
        foreign.need !== 'missing' || unrelated.need !== 'none') {
      return { ok: false, reason: 'simulation evidence assessment changed', diff: JSON.stringify(observed) };
    }
    return { ok: true };
  },
}];
