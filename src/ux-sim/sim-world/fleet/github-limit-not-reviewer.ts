// Drive the shipped review-loop tick with dead review processes and their real plain log tails.
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { readReviewLoopState, writeReviewLoopState } from '../../../kit/review-loop/index.js';
import type { SimWorldScenario } from '../types.js';

const at = new Date('2027-01-04T01:00:00Z');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-GITHUB-LIMIT-IS-NOT-THE-REVIEWER',
  title: 'GitHub limits do not count against reviewers',
  async run(ctx) {
    const failures: string[] = [];
    for (const c of [
      { part: 'C1', log: 'GitHub API error\nrequest failed\nrate limit exceeded', expected: 0 },
      { part: 'E1', log: 'provider overload', expected: 1 },
      { part: 'U1', log: 'GitHub API error\nrequest failed\nrate limit exceeded', expected: 0 },
    ]) {
      const root = join(ctx.universeRoot, c.part), card = loadCard('review-loop');
      const home = agentHome(root, card.id), memory = fileAgentMemory(root, card.id, card.supervisor);
      const state = readReviewLoopState(home);
      state.runs.push({ pr: 52000, head: 'abcdef012345abcdef012345abcdef012345abcd', reviewer: 'terra', startedAt: at.toISOString(), pid: null, token: 'finished', log: 'review.log', attempt: 1 });
      if (!writeReviewLoopState(home, state)) throw new Error(`${c.part}: expected saved review run, observed write failure`);
      let released = 0;
      const deps: ReviewLoopDeps = {
        landRows: () => [], landQueueP0: () => new Set(), trainRequests: () => [], overCap: () => null,
        freeSlots: () => 0, result: () => null, alive: () => false, logTail: () => c.log,
        decide: () => { throw new Error('unexpected reviewer selection in settlement-only scene'); },
        start: () => { throw new Error('unexpected review start in settlement-only scene'); },
        release: () => { released++; }, heartbeat: () => {}, stop: () => true,
        writeTriage: () => true, post: () => null,
      };
      const body = createReviewLoopBody({ stateRoot: root, card }, deps);
      await tickAgent(card, body, { memory, post: () => null, beat: () => {}, llm: null }, at);
      const after = readReviewLoopState(home);
      const actual = after.overload.terra?.streak ?? 0;
      if (actual !== c.expected || released !== 1 || after.runs.length !== 0)
        failures.push(`${c.part}: expected overload streak ${c.expected}, one release and zero runs; observed streak ${actual}, releases ${released}, runs ${after.runs.length}`);
      ctx.recorder.event('review-loop:limit', { part: c.part, log: c.log, actual, released, remaining: after.runs.length });
    }
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
