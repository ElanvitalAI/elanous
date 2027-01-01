import { simWorldScenarios as desktopScenarios } from '../desktop/terminal-new-shell-takes-keys-rest-remaining.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62354-PROOF',
  title: 'Terminal panel focus and the real shell path both remain working',
  async run(ctx) {
    let panel = false;
    let shell = false;
    const recorder = {
      ...ctx.recorder,
      event(kind: string, data?: Readonly<Record<string, unknown>>) {
        ctx.recorder.event(kind, data);
        const row = data;
        if (kind === 'C1.selected-shell-focus' && row?.activeId === 'new-cell' && row.c1 === true) panel = true;
        if (kind === 'desktop.new-shell.keyboard' && row?.focused === true && row.live === 1 && typeof row.output === 'string' && row.output.includes('FOCUS_WORKS')) shell = true;
      },
    };
    const outcome = await desktopScenarios[0]!.run({ ...ctx, recorder });
    if (!outcome.ok) return outcome;
    if (!panel || !shell) return simWorldFailure(`Missing observed focus or shell execution: panel=${panel}, shell=${shell}`);
    return { ok: true };
  },
}];
