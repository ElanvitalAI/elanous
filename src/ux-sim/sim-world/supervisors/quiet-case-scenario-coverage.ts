import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { verifyQuietCaseEndsItsRepair } from './QUIET-CASE-ENDS-ITS-REPAIR.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'QUIET-CASE-SCENARIO-COVERAGE',
    title: 'Quiet-case scenario covers closure and racing reports',
    async run(ctx) {
      try {
        const result = await verifyQuietCaseEndsItsRepair(ctx.universeRoot);
        if (result.quiet[1] !== 'closed' || result.quiet[2] !== 'done') {
          return simWorldFailure('quiet closure did not retire its goal', JSON.stringify(result));
        }
        if (result.protected[1] !== 'verified' || result.protected[2] !== 0) {
          return simWorldFailure('protected case was not kept silent', JSON.stringify(result));
        }
        if (result.silent[1] !== 'open' || result.silent[2] !== 0) {
          return simWorldFailure('silent case became reportable', JSON.stringify(result));
        }
        if (result.recurrence[1] !== 2 || result.recurrence[2] !== 'done') {
          return simWorldFailure('recurrence was not deduplicated and retired', JSON.stringify(result));
        }
        if (result.race[1] !== 'open-while-locked' || result.race[2] !== 'done-after-sweep') {
          return simWorldFailure('report racing with closure did not stay open', JSON.stringify(result));
        }
        ctx.recorder.event('quiet-case.coverage', {
          closure: 'closed',
          goalRetirement: 'done',
          protected: 'silent',
          silent: 'silent',
          recurrence: 2,
          reportRace: 'open-while-locked',
        });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
      }
    },
  },
];
