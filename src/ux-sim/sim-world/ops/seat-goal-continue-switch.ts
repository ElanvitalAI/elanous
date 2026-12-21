import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadSeatQuietPolicy, seatGoalContinueEnabled } from '../../../seat/seat-quiet-policy.js';
import { createGoalContinue, isGoalContinueEnabledByEnv } from '../../../tui/input/goal-continue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SEAT-GOAL-CONTINUE-SWITCH',
  title: 'A disabled seat skips goal continuation while another seat honors the environment switch',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'graphs', 'policies');
    mkdirSync(dir, { recursive: true });
    const loadPolicy = (defaultEnabled: boolean) => {
      writeFileSync(join(dir, 'seat-quiet.yaml'), `goal_continue:
  default: ${defaultEnabled}
  seats:
    op: false
    TC: true
    UX:
`);
      return loadSeatQuietPolicy({ root: ctx.universeRoot, overlay: doc => doc });
    };
    // Exercise each explicit override against the opposite default, and inheritance against both.
    const on = loadPolicy(true);
    const off = loadPolicy(false);
    for (const [policy, seat, value, expected, harnessRole = ''] of [
      [on, 'OP', '1', 0], [on, 'TC', '1', 1], [on, 'UX', '', 1], [on, 'TC', '0', 0],
      [off, 'TC', '1', 1], [off, 'UX', '', 0], [off, 'TC', '0', 0],
      // MK has no entry at all. A harness child must stay idle even with both switches on.
      [on, 'MK', '1', 1], [off, 'MK', '1', 0], [off, 'TC', '1', 0, 'implement'],
    ] as const) {
      const env = { NODE_ENV: 'test' as const, ELANOUS_TUI_GOAL_CONTINUE: value, ELANOUS_HARNESS_ROLE: harnessRole };
      const origins: string[] = [];
      const controller = createGoalContinue({
        seat,
        isEnabled: () => isGoalContinueEnabledByEnv(env) && seatGoalContinueEnabled(policy, seat),
        startTurnIfIdle: (_, opts) => {
          origins.push(opts.origin);
          return { opened: true, turnId: 'sim-turn' };
        },
        defer: () => {}, notify: () => {}, log: () => {},
      });
      // A max_turns stop also consults the host's independent seat-cap retry limit.
      controller.noteTurnEnded({ lines: ['Step 1 complete. Remaining work is unfinished.'] });
      controller.check();
      const evidence = { defaultEnabled: policy.goalContinue.default, seat, value, harnessRole, origins, expected };
      ctx.recorder.event('seat.goal-continue', evidence);
      if (origins.length !== expected || origins.some(origin => origin !== 'goal-continue')) {
        return simWorldFailure(JSON.stringify(evidence), 'Unexpected goal continuation turns');
      }
    }
    return { ok: true, reason: 'OP stayed idle, UX inherited both defaults, and TC continued unless vetoed.' };
  },
}];
