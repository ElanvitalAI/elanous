import { runAction } from '../../../win-actions/run.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SERVICE-LOOK-AND-RESTART', title: 'Inspect a stopped printer service',
  async run(ctx) {
    try {
      let input = '';
      const result = await runAction('service.look', { name: 'Spooler' }, {
        root: process.cwd(), log: () => {},
        spawn: (_file, _args, _env, data) => {
          input = data;
          return { status: 0, stdout: JSON.stringify({ ok: true, result: { name: 'Spooler', state: 'Stopped', dependents: [], recentErrors: [] } }) };
        },
      });
      if (input !== '{"name":"Spooler"}') throw Error(`expected Spooler JSON input; observed ${input}`);
      const response = result.result as { ok: boolean; result: { name: string; state: string; dependents: unknown[]; recentErrors: unknown[] } };
      if (!result.ok || !response.ok || response.result.name !== 'Spooler' || response.result.state !== 'Stopped' || !Array.isArray(response.result.dependents) || !Array.isArray(response.result.recentErrors)) throw Error(`expected stopped Spooler inspection; observed ${JSON.stringify(result)}`);
      ctx.recorder.event('service.look', { state: response.result.state });
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
  },
}];
