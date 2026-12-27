// PROMISE-KEPT-HANDS-OFF-NO-CLAUDE-DAY — evidence scene for the shipped pipeline-council entry.
// Only the fleet event source is synthetic. The verifier, count, share calculation and shortfall response check are real.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCouncilNode } from '../../../kit/pipeline-council/node.js';
import type { HandsOffEvidence } from '../../../kit/pipeline-council/hands-off.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** What the node answers to `hands-off-verify`; its other operations answer with other fields. */
interface HandsOffAnswer { ok: boolean; expected: string; observed: string; report: { countedBy: unknown; shortfalls: { landed: number }[] } }

const START = Date.parse('2026-12-27T00:00:00.000Z');

function evidence(seed: number, broken: boolean): HandsOffEvidence {
  const hours = Array.from({ length: 24 }, (_, index) => {
    const at = new Date(START + index * 3_600_000).toISOString();
    const count = broken && index === 7 ? 49 : 50 + ((seed + index) % 4);
    return {
      at,
      pullRequests: Array.from({ length: count }, (_, pr) => ({
        mergedAt: new Date(START + index * 3_600_000 + pr * 1_000).toISOString(),
        mergedBy: pr < Math.ceil(count * 0.95) ? 'system' : 'human',
      })),
    };
  });
  return {
    hours,
    commands: [],
    ownerResponses: broken ? [{ shortfallAt: new Date(START + 7 * 3_600_000).toISOString(), cause: 'synthetic throughput line removed', action: 'restore the landing lane', actedAt: new Date(START + 7 * 3_600_000 + 19 * 60_000).toISOString() }] : [],
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-HANDS-OFF-NO-CLAUDE-DAY',
  title: 'The shipped pipeline-council verifier counts a Claude-free 24-hour fleet result and rejects a shortfall',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'hands-off');
    mkdirSync(root, { recursive: true });
    const loaded = { policy: { meeting: { every_min: 60, due_min: 60, improve_ratio: .2, hold_when_improving: 1, autopsy_after_steps: 2, source_timeout_ms: 1, tail_bytes: 1, same_red_decide: 2, chair: 'TC', undecided_to: 'OP' }, ladder: ['owner', 'COS'], stages: [], sources: {}, signals: [], doctor_stage_map: {} } as never, owners: {}, deputies: {} };
    const run = async (seed: number, broken: boolean): Promise<HandsOffAnswer> => {
      const path = join(root, `evidence-${seed}-${broken ? 'red' : 'green'}.json`);
      writeFileSync(path, JSON.stringify(evidence(seed, broken)));
      return await runCouncilNode({ nodeInput: { operation: 'hands-off-verify' }, input: { vars: { stateRoot: root, handsOffEvidenceFile: path } }, outputs: {} } as never, { now: () => START, readSources: async () => ({}), post: () => {}, capacity: () => [] }, loaded) as unknown as HandsOffAnswer;
    };
    for (const seed of [1, 2, 3]) {
      const result = await run(seed, false);
      if (!result.ok) return simWorldFailure(`C1/C2 expected green for seed ${seed}; expected 24 hours ≥50/hour and ≥90% system merge share, observed ${result.observed}`);
      ctx.recorder.event('hands-off.green', { seed, observed: result.observed, countedBy: result.report.countedBy });
    }
    const red = await run(1, true);
    if (red.ok) return simWorldFailure(`expected red after removing the product-preserved throughput line; observed ${red.observed}`);
    if (!red.observed.includes('minimum landed/hour=49') || !red.report.shortfalls.some(row => row.landed === 49))
      return simWorldFailure(`red evidence must name expected ≥50/hour and observed 49; expected minimum landed/hour=49, observed ${red.observed}`);
    ctx.recorder.event('hands-off.red', { expected: red.expected, observed: red.observed });
    return { ok: true };
  },
}];
