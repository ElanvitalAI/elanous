import { Command } from 'commander';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import { measureFirstTries, type BrdWay, type CompletedFirstTry } from '../../../kit/brd-first-try/index.js';
import type { GoalOutcome } from '../../../kit/fleet-conductor/execution-yield.js';
import { loadCausePolicy } from '../../../kit/fleet-conductor/failure-causes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-28T12:00:00Z');
const WINDOW_MS = 3 * 60 * 60 * 1000;

const entry = (
  goal: string,
  reason: string,
  cls: GoalOutcome['class'] = 'agent-fail',
  finishedAt = '2026-12-28T12:00:00Z',
  attempts = 1,
): CompletedFirstTry => ({
  attempts,
  finishedAt,
  outcome: { goal, reason, class: cls, wallMin: null, peakRssMb: null, body: 'subagent' },
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64143-PROOF',
  title: 'BRD first-try PR measurement, human blocker exclusion, unreadable ledger guard, and win office CLI registration',
  async run(ctx) {
    const policy = loadCausePolicy();

    // 1. Commit outcomes count as non-PR first-attempt outcomes rather than turning the whole reading into unknown (null).
    const withCommit = measureFirstTries([entry('COMMIT-1', '', 'commit'), entry('PR-1', '', 'pr')], NOW, WINDOW_MS, policy);
    if (withCommit.first_try_pr_share !== 0.5) {
      return simWorldFailure('Commit outcome must count as a non-PR first attempt', JSON.stringify(withCommit));
    }

    // 2. Actionable causes are grouped by way while human decision and authority blockers remain untouched.
    const mixed = measureFirstTries([
      entry('PR-A', '', 'pr'),
      entry('SPLIT-1', 'needs decomposition'),
      entry('SPLIT-2', 'needs decomposition'),
      entry('CRIT-1', 'goal-elaboration-protected-path'),
      entry('DONE-1', 'already green'),
      entry('PREREQ-1', 'split child PR head unconfirmed'),
      entry('HUMAN-DECISION', 'already green; needs-decision'),
      entry('HUMAN-AUTH', 'needs decomposition; permission denied'),
      entry('HUMAN-EACCES', 'goal-elaboration-protected-path; EACCES'),
    ], NOW, WINDOW_MS, policy);

    const topWay = (Object.entries(mixed.causes) as [BrdWay, readonly string[]][])
      .sort((a, b) => b[1].length - a[1].length)[0];
    const causesOk =
      mixed.first_try_pr_share === 1 / 9 &&
      topWay?.[0] === 'split' &&
      mixed.causes.split.join(',') === 'SPLIT-1,SPLIT-2' &&
      mixed.causes.criteria.join(',') === 'CRIT-1' &&
      mixed.causes.done.join(',') === 'DONE-1' &&
      mixed.causes.prerequisite.join(',') === 'PREREQ-1';
    if (!causesOk) {
      return simWorldFailure('Actionable cause grouping or human blocker exclusion failed', JSON.stringify(mixed));
    }

    // 3. Unreadable or invalid ledgers cannot be measured and produce no repair actions.
    for (const unreadable of [null, [], [entry('BAD-TIME', '', 'pr', 'not-a-date')], [entry('IN-FLIGHT', '', 'continue')]]) {
      const reading = measureFirstTries(unreadable, NOW, WINDOW_MS, policy);
      const anyCause = Object.values(reading.causes).some(list => list.length > 0);
      if (reading.first_try_pr_share !== null || anyCause) {
        return simWorldFailure('Unreadable ledger must return null share and empty causes', JSON.stringify(reading));
      }
    }

    // 4. Merged win-office CLI registers all member commands once without duplicate `add`.
    const program = new Command('elanous');
    registerWinOfficeCommands(program);
    const officeNames = program.commands
      .find(c => c.name() === 'win')
      ?.commands.find(c => c.name() === 'office')
      ?.commands.map(c => c.name())
      .sort();
    const expectedOffice = ['add', 'down', 'remove', 'replace', 'reset', 'status', 'up'];
    if (JSON.stringify(officeNames) !== JSON.stringify(expectedOffice)) {
      return simWorldFailure('Win office command registration mismatch', JSON.stringify(officeNames));
    }

    ctx.recorder.event('land-repair-64143', {
      withCommitShare: withCommit.first_try_pr_share,
      mixedShare: mixed.first_try_pr_share,
      topWay: topWay?.[0],
      officeNames,
    });
    return { ok: true };
  },
}];
