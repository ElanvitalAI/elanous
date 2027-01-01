// CAUSE-ELSEWHERE-8BAE3767EC — PHONE-ACTIONS-ONE-LIST expects next-meeting and all other phone actions remain pinned
// Scaffolded by `eln sim new` (내부 문서 `SIMKIT` §4). Fill in run(): drive the real code under test against fake
// devices in ctx.universeRoot, record what it did (ctx.recorder.event / step) and `simkit.metric` numbers for A/B,
// and compare against literals (never values read back from the product). Then flip the expect row to green.
import { listActions } from '../../../actions/list.js';
import { simWorldScenarios as phoneActionsScenarios } from '../nexus/PHONE-ACTIONS-ONE-LIST.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAUSE-ELSEWHERE-8BAE3767EC',
    title: 'PHONE-ACTIONS-ONE-LIST expects next-meeting and all other phone actions remain pinned',
    brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
    async run(ctx) {
      // C1 & U1: The shipped PHONE-ACTIONS-ONE-LIST scenario runs list, ask, keep, status, risky
      // and asserts next-meeting is in the /v1/actions list.
      const target = phoneActionsScenarios.find((s) => s.id === 'PHONE-ACTIONS-ONE-LIST');
      if (!target) return simWorldFailure('missing PHONE-ACTIONS-ONE-LIST scenario', 'C1: target scenario missing');

      const result = await target.run(ctx);
      if (!result.ok) return result;

      // E1: All sibling scenarios exported by PHONE-ACTIONS-ONE-LIST.ts stay pinned.
      const expectedIds = [
        'PHONE-ACTIONS-ONE-LIST',
        'PHONE-ACTION-ASKS-IN-A-NEW-CHAT',
        'PHONE-ACTION-KEEPS-ONCE',
        'PHONE-ACTION-SAYS-THE-STATE',
        'PHONE-ACTION-NEEDS-THE-FINGER',
      ];
      const actualIds = phoneActionsScenarios.map((s) => s.id);
      if (JSON.stringify(actualIds) !== JSON.stringify(expectedIds)) {
        return simWorldFailure(
          `pinned scenarios mismatch: expected ${JSON.stringify(expectedIds)}, got ${JSON.stringify(actualIds)}`,
          'E1: sibling scenarios in PHONE-ACTIONS-ONE-LIST.ts changed',
        );
      }

      // Independent literal check against listActions(): next-meeting is present with expected fields.
      const listed = listActions();
      const nextMeeting = listed.actions.find((one) => one.id === 'next-meeting');
      if (!nextMeeting || nextMeeting.title.ko !== '다음 일정' || nextMeeting.kind !== 'look') {
        return simWorldFailure(
          `listActions() missing expected next-meeting: saw ${JSON.stringify(nextMeeting)}`,
          'U1: next-meeting missing or malformed in listActions()',
        );
      }

      ctx.recorder.event('cause-elsewhere.verified', {
        scenario: target.id,
        pinnedCount: actualIds.length,
        hasNextMeeting: true,
        ok: true,
      });
      return { ok: true };
    },
  },
];
