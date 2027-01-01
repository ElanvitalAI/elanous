// The existing train scenario runs the real queue and individual lane against fake landing devices.
import { serve, wrong } from './train-picks-while-it-lands.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ASK-RUN-653F7074-7E07-46ED-88EE-F0F87D3C3451-REST-OPEN',
  title: 'The train picks while earlier cars land',
  async run(ctx) {
    const concurrent = await serve({ files: ['a.txt', 'b.txt'] }, ctx.universeRoot);
    if (concurrent.whileFirst.join() !== '2' || concurrent.landed.join() !== '1,2') return simWorldFailure('C1: the next car did not leave while the first landed', JSON.stringify(concurrent));
    const paths = ['src/kit/receipt/example.ts', 'src/land-graph/train/security.ts', 'src/billing/example.ts', 'src/cleanup/example.ts'];
    for (const path of paths) {
      const barrier = await serve({ files: ['a.txt', path, 'c.txt'] }, ctx.universeRoot);
      if (barrier.whileFirst.length !== 0 || barrier.most !== 1 || barrier.order.join() !== '1,2,3' || barrier.landed.join() !== '1,2,3') return simWorldFailure(`C2: a car passed the barrier ${path}`, JSON.stringify(barrier));
    }
    const failures = await wrong();
    ctx.recorder.event('train.open-pieces', { concurrent, paths, failures });
    if (failures.length !== 0) return simWorldFailure('C3: an existing train scenario failed', failures.join('\n'));
    return { ok: true };
  },
}];
