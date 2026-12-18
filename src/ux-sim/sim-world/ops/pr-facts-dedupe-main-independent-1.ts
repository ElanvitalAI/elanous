import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileDeskStore, parseJobKinds } from '../../../kit/gate-desk/index.js';
import { createPrFactsPort } from '../../../kit/pr-facts/port.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PR-FACTS-DEDUPE-MAIN-INDEPENDENT-1',
  title: 'Main movement preserves queued PR facts and head movement supersedes once',
  async run(ctx) {
    const store = fileDeskStore(join(ctx.universeRoot, 'desk'));
    const kinds = parseJobKinds(readFileSync('graphs/policies/job-kinds.yaml', 'utf8'));
    const original = [['a'.repeat(40), 'c'.repeat(40), 'queued']];
    const replaced = [['a'.repeat(40), 'c'.repeat(40), 'cancelled'], ['b'.repeat(40), 'e'.repeat(40), 'queued']];
    // Reopen the port on each observation so only the persisted desk carries state.
    for (const [head, main, expected] of [
      ['a', 'c', original], ['a', 'd', original], ['a', 'e', original],
      ['b', 'e', replaced], ['b', 'e', replaced],
    ] as const) {
      const port = createPrFactsPort({
        home: join(ctx.universeRoot, 'home'), desk: () => ({ store, kinds }),
        inputs: () => ({ main: main.repeat(40), build: '1'.repeat(40), policyHash: 'f'.repeat(64) }),
        by: 'simkit', prefetchMax: 1, log: () => {},
      });
      port(42, head.repeat(40), null, false);
      const jobs = store.list().map(job => [job.params.head, job.params.main, job.status]).sort();
      ctx.recorder.event('pr-facts.queue', { head, main, jobs });
      if (!isDeepStrictEqual(jobs, expected)) {
        return simWorldFailure(`head=${head} main=${main}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(jobs)}`);
      }
    }
    return { ok: true };
  },
}];
