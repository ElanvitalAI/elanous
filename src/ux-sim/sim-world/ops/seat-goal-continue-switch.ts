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
    // An enabled default makes ignoring the explicit false observable. An empty override inherits.
    writeFileSync(join(dir, 'seat-quiet.yaml'), `goal_continue:
  default: true
  seats:
    op: false
    TC: true
    UX:
`);
    const policy = loadSeatQuietPolicy({ root: ctx.universeRoot, overlay: doc => doc });
    for (const [seat, value, expected] of [
      ['OP', '1', 0], ['TC', '1', 1], ['UX', '', 1], ['TC', '0', 0],
    ] as const) {
      const env = { NODE_ENV: 'test' as const, ELANOUS_TUI_GOAL_CONTINUE: value };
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
      const evidence = { seat, value, origins, expected };
      ctx.recorder.event('seat.goal-continue', evidence);
      if (origins.length !== expected || origins.some(origin => origin !== 'goal-continue')) {
        return simWorldFailure(JSON.stringify(evidence), 'Unexpected goal continuation turns');
      }
    }
    return { ok: true, reason: 'OP stayed idle, TC and UX continued, and the environment veto stopped TC.' };
  },
}];
