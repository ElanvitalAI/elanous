// A fleet batch uses the real host type-check ledger. The existing fleet scenes provide independent literal expectations.
import { join } from 'node:path';
import { redOf } from '../fleet/host-memory-ledger-bodies.js';
import { cliForcedStop, cliWait, productionStop } from './memory-seat-production-stop.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ASK-RUN-AF4205E5-1E3B-4246-AF78-FB06C508A845-2-REST-OPEN',
  title: 'Memory seats return after a forced body stop',
  async run(ctx) {
    for (const [name, dir] of [['', 'completion'], ['-TIME-OVER', 'wait'], ['-FORCED-STOP', 'stop']] as const) {
      const red = await redOf(name, join(ctx.universeRoot, dir));
      ctx.recorder.event('memory-seat', { name, ok: red === null });
      if (red !== null) return simWorldFailure(`memory seat ${dir} differs`, red);
    }
    const cli = await cliWait(join(ctx.universeRoot, 'cli-wait'));
    ctx.recorder.event('cli-wait', { cli });
    if (JSON.stringify(cli) !== JSON.stringify([true, 'stopped', false, ['external']])) return simWorldFailure('CLI memory seat wait differs', JSON.stringify(cli));
    const forced = await cliForcedStop(join(ctx.universeRoot, 'cli-forced-stop'));
    ctx.recorder.event('cli-forced-stop', { forced });
    if (JSON.stringify(forced) !== JSON.stringify(['stopped', true, 'SIGKILL', 0])) return simWorldFailure('CLI forced stop differs', JSON.stringify(forced));
    const stopped = await productionStop(join(ctx.universeRoot, 'production-stop'));
    ctx.recorder.event('production-stop', { stopped });
    if (JSON.stringify(stopped) !== JSON.stringify(['stopped', true, 'SIGKILL', 0])) return simWorldFailure('production forced stop differs', JSON.stringify(stopped));
    return { ok: true };
  },
}];
