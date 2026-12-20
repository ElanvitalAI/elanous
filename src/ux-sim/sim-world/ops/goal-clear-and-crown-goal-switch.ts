import { AssertionError, strict as assert } from 'node:assert';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAutopilot, readAutopilotState } from '../../../session-autopilot/autopilot.js';
import { handleGoalClearSlash } from '../../../tui/goal-clear-slash.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CLEAR-AND-CROWN-GOAL-SWITCH',
  title: 'Clearing a goal survives restart and crown auto-apply follows seat configuration',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'goal-switch-'));
    const file = join(dir, 'state.json');
    const config = join(dir, 'crown-goal-config.json');
    const start = () => {
      const pilot = createAutopilot({ file, coordinator: true, now: () => 1795582800000 });
      pilot.refresh();
      return pilot;
    };
    try {
      const pilot = start();
      const first = { msgId: 101, sender: 'OP', crownDirective: '41', goal: 'Review release' };
      assert.equal(pilot.observeMail([first]), true);
      assert.equal(pilot.state().goal, '[지시] Review release');

      const lines: string[] = [];
      handleGoalClearSlash(['clear'], lines, { passive: false }, pilot, () => pilot.refresh());
      assert.equal(pilot.state().goal, undefined);
      const closed = readAutopilotState(file)?.closedFirstClass;
      ctx.recorder.event('goal.clear', { lines, closed });
      assert.deepEqual(closed, ['goal:101']);

      const restarted = start();
      assert.equal(restarted.state().goal, undefined);
      assert.equal(restarted.observeMail([first]), false, 'cleared mail replayed');
      const next = { msgId: 102, sender: 'OP', crownDirective: '42', goal: 'Publish release' };
      writeFileSync(config, '{"autoApply":false}');
      assert.equal(restarted.observeMail([next]), false, 'disabled crown mail applied');
      assert.equal(restarted.state().goal, undefined);
      writeFileSync(config, '{"autoApply":true}');
      assert.equal(restarted.observeMail([next]), true);
      assert.equal(restarted.state().goal, '[지시] Publish release');
      ctx.recorder.event('goal.reenabled', { goal: restarted.state().goal });
      return { ok: true };
    } catch (error) {
      if (!(error instanceof AssertionError)) throw error;
      return simWorldFailure(`expected ${JSON.stringify(error.expected)}, got ${JSON.stringify(error.actual)}`, error.message);
    }
  },
}];
