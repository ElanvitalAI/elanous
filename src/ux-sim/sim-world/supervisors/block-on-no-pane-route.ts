import { blockTargetPane } from '../../../kit/work-pull/block-target.js';
import { workBlock, type BlockTargetPane } from '../../../steward/space/cell-block.js';
import type { SimWorldScenario } from '../types.js';

function observeBlockTarget(targetPane: BlockTargetPane) {
  const effects: string[] = [];
  const result = workBlock('SIM-HAND', 'SIM-CELL', { on: 'SIM-RESPONDER', reason: 'Decision needed' }, {
    targetPane,
    now: () => 0,
    version: '0.4.7',
    cells: () => [{ id: 'SIM-CELL', status: 'yellow', owner: 'SIM-HAND' }],
    scopeOf: () => 'SIM-COORDINATOR',
    blocks: () => [],
    swap: () => { effects.push('owner changed'); return { outcome: 'swapped' }; },
    mail: () => { effects.push('mail sent'); return 1; },
    record: () => { effects.push('block recorded'); },
  });
  return { result, effects };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BLOCK-ON-NO-PANE-ROUTE',
  title: 'Refuse an explicit work block target with no live pane before parking the cell',
  async run(ctx) {
    const complete = [{ reach: 'local' }, { reach: 'up' }];
    const exited = { seat: 'SIM-RESPONDER', state: 'exited' };
    const cases = [
      { expected: 'no-pane', hosts: complete, panes: [] },
      { expected: 'no-pane', hosts: complete, panes: [exited] },
      { expected: 'live', hosts: complete, panes: [exited, { cwd: '/seats/SIM-OLD', state: 'running' }] },
      { expected: 'unknown', hosts: [{ reach: 'local' }, { reach: 'down' }], panes: [] },
    ];
    for (const { expected, ...listing } of cases) {
      const targetPane = blockTargetPane('SIM-RESPONDER', { exitCode: 0, message: JSON.stringify(listing) },
        (seat) => seat === 'SIM-OLD' ? 'SIM-RESPONDER' : seat);
      const { result, effects } = observeBlockTarget(targetPane);
      ctx.recorder.event('work-block-target', { expected, listing, targetPane, result, effects });
      if (targetPane !== expected) return { ok: false, diff: `Expected ${expected}, observed ${targetPane}` };
      const ok = expected === 'no-pane'
        ? result.code === 2 && result.line.includes('SIM-RESPONDER has no live pane') && effects.length === 0
        : result.code === 0 && effects.join(',') === 'owner changed,mail sent,block recorded';
      if (!ok) return { ok: false, diff: JSON.stringify({ targetPane, result, effects }) };
    }
    return { ok: true };
  },
}];
