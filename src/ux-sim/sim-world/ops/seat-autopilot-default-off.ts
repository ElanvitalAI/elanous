import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAutopilot } from '../../../session-autopilot/autopilot.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SEAT-AUTOPILOT-DEFAULT-OFF',
  title: 'Coordinator autopilot starts off and preserves explicit opt-in',
  async run(ctx) {
    const file = join(ctx.universeRoot, 'autopilot.json');
    const boot = () => createAutopilot({
      file, coordinator: true, seat: 'OP', now: () => 1_800_000_000_000,
      log: (event, data) => ctx.recorder.event('autopilot.' + event, data),
    });
    for (const [phase, on, by] of [
      ['fresh', false, 'default-off'],
      ['legacy', false, 'default-off'],
      ['restart', true, 'slash'],
    ] as const) {
      if (phase === 'legacy') {
        writeFileSync(file, JSON.stringify({ v: 1, on: true, by: 'default', since: 1_799_999_999_000 }));
      }
      const pilot = boot();
      const state = pilot.refresh();
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      ctx.recorder.event('coordinator.boot', { phase, on: state.on, by: state.by, saved });
      if (state.on !== on || state.by !== by || saved.on !== on || saved.by !== by) {
        return simWorldFailure(phase, `Expected live and persisted on=${on}, by=${by}`);
      }
      if (phase === 'legacy') pilot.set({ on: true }, 'slash');
    }
    ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0 });
    return { ok: true, reason: 'Fresh and legacy defaults are off. Explicit opt-in survives restart.' };
  },
}];
