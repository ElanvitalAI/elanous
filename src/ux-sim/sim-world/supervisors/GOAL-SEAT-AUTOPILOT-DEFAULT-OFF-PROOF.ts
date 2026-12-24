import assert from 'node:assert/strict';
import {
  AUTOPILOT_EMPTY, autopilotStateFile, createAutopilot, readAutopilotState, writeAutopilotState,
} from '../../../session-autopilot/autopilot.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SEAT-AUTOPILOT-DEFAULT-OFF-PROOF',
  title: 'Coordinator boot and setter mail stay quiet until a crown goal or explicit switch',
  async run({ universeRoot, seed, recorder }) {
    const file = autopilotStateFile(universeRoot, {
      baseRoot: universeRoot, userRoot: universeRoot, env: { NODE_ENV: 'test', ELANOUS_TRACK: 'OP' },
    });
    const boot = () => {
      const pilot = createAutopilot({
        file, coordinator: true, now: () => seed,
        log: (event, data) => recorder.event(`autopilot.${event}`, data),
      });
      pilot.refresh();
      return pilot;
    };
    let step = 'boot';
    const check = (pilot: ReturnType<typeof boot>, phase: string, on: boolean, by: string) => {
      step = phase;
      const disk = readAutopilotState(file);
      const observed = { active: pilot.isActive(), on: disk?.on, by: disk?.by };
      recorder.event(phase, observed);
      assert.deepEqual(observed, { active: on, on, by });
    };
    try {
      check(boot(), 'fresh', false, 'default-off');
      writeAutopilotState(file, { ...AUTOPILOT_EMPTY, on: true, by: 'default', since: seed });
      const pilot = boot();
      check(pilot, 'legacy', false, 'default-off');
      const setter = { sender: 'OP', msgId: seed, goal: 'Review queue', body: 'Review queue', text: 'Review queue' };
      step = 'setter';
      pilot.observeMail([setter]);
      assert(readAutopilotState(file)?.firstClass?.some(goal => goal.text === setter.goal), 'Setter goal was not saved');
      check(pilot, 'setter', false, 'default-off');
      const crown = { ...setter, msgId: seed + 1, crownDirective: String(seed), goal: 'Publish release' };
      pilot.observeMail([crown]);
      check(pilot, 'crown', true, 'goal-mail');
      pilot.set({ on: false }, 'slash');
      const stopped = boot();
      stopped.observeMail([{ ...crown, msgId: crown.msgId + 1, crownDirective: String(crown.msgId) }]);
      check(stopped, 'explicit-off', false, 'slash');
      stopped.set({ on: true }, 'slash');
      check(boot(), 'explicit-on', true, 'slash');
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'Coordinator autopilot switch or goal persistence changed', diff: `${step}: ${String(error)}` };
    }
  },
}];
