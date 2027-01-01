import { readPrBaseNameWithRetry } from '../../../cli/pr-land-base-read.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-9694760AC1196C3ED9287030-PROOF',
  title: 'Heavy-remote final base reads retry empty successful gh responses',
  async run(ctx) {
    const responses = [
      { ok: true, out: '', err: '' },
      { ok: true, out: JSON.stringify({ baseRefName: 'main' }), err: '' },
    ];
    const calls: string[] = [];
    const waits: number[] = [];
    const result = await readPrBaseNameWithRetry({
      pr: '26022',
      cwd: ctx.universeRoot,
      run: (_command, args) => {
        calls.push(args.join(' '));
        return responses[calls.length - 1] ?? { ok: true, out: '', err: '' };
      },
      sleep: async (ms) => { waits.push(ms); },
    });
    const observed = { result, calls, waits };
    ctx.recorder.event('heavy-remote-final-base-read', observed);
    const passed = result.baseRefName === 'main'
      && result.attempts === 2
      && calls.length === 2
      && waits.length === 1;
    return passed
      ? { ok: true }
      : { ok: false, diff: JSON.stringify(observed), reason: 'empty successful gh response was not retried' };
  },
}];
