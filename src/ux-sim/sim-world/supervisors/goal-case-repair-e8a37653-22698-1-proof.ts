// GOAL-CASE-REPAIR-E8A37653-22698-1-PROOF — Empty repair explanations remain in incomplete summaries.
// The fixture uses the real child-harness fleet driver and only fakes git/child devices.
import { runRepair } from './repair-no-ship-fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CASE-REPAIR-E8A37653-22698-1-PROOF',
    title: 'Empty repair explanations remain in incomplete summaries',
    async run(ctx) {
      const explained = await runRepair(ctx.universeRoot, 'explained');
      const explainedSummary = explained.summary;
      const unavailable = await runRepair(ctx.universeRoot, 'unavailable');
      const unavailableSummary = unavailable.summary;

      const checks = [
        ['blocked empty shipment stays explicit', explained.state === 'blocked' && explained.reason.includes('nothing to ship')],
        ['first explanation line survives', explainedSummary.includes('The violet lantern was already aligned.')],
        ['later explanation line survives', explainedSummary.includes('The checkout produced no new artifact.')],
        ['missing explanation stays honest', unavailableSummary.includes('nothing to ship') && !unavailableSummary.includes('implementation explanation:')],
      ] as const;
      ctx.recorder.event('empty-repair-summary', Object.fromEntries(checks.map(([name, passed]) => [name, passed])));
      const failed = checks.find(([, passed]) => !passed);
      return failed ? simWorldFailure(`Expected ${failed[0]} to pass; observed false.`) : { ok: true };
    },
  },
];
