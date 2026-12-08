import { verbPlainDir, verbPlainDirContract } from './verb-plain-dir.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WORKGRAPH-ENVELOPE-PART-CONTRACT',
    title: 'The inquiry investigation maker delivers its contracted envelope and completes verification',
    async run(ctx) {
      // Replay the inquiry investigation contract from the rehearsal using a synthetic company.
      // Both cases run the shipped research graph with only the brain replaced.
      const contracted = await verbPlainDirContract(ctx.universeRoot);
      ctx.recorder.event('inquiry.contract', contracted.observed);
      if (!contracted.ok) return { ok: false, reason: contracted.reason!, diff: JSON.stringify(contracted.observed) };

      const uncontracted = await verbPlainDir(ctx.universeRoot);
      ctx.recorder.event('inquiry.no-contract', uncontracted.observed);
      if (!uncontracted.ok) return { ok: false, reason: uncontracted.reason!, diff: JSON.stringify(uncontracted.observed) };
      return { ok: true };
    },
  },
];
