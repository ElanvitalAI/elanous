// Exercise the capsule shipping door with a synthetic git device and a refusing pre-ship check.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { endAfterShip, shipLocal } from '../../../worker/capsule-ship-to-hq.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-50760A7A-12949-1-REST-W1',
  title: 'Preserve multiline repair test diagnostics',
  async run(ctx) {
    mkdirSync(join(ctx.universeRoot, 'ship'), { recursive: true });
    const end = { state: 'done' as const, turns: 1, sessionId: null, reason: 'done', reply: '' };
    const calls: string[] = [];
    const git = (args: readonly string[]) => {
      calls.push(args.join(' '));
      if (args[0] === 'status') return '';
      if (args[0] === 'rev-list') return '1';
      if (args[0] === 'rev-parse') return 'abc';
      throw new Error(`unexpected git ${args.join(' ')}`);
    };
    const input = { id: 'one', goalId: 'CELL', goal: 'repair', baseSha: 'base', end,
      policy: { env: 'SHIP', value: '1', from: 'a', runtime: 'b', branchPrefix: 'capsule/' }, git };
    const result = shipLocal({ ...input, beforeShip: () => { throw new Error('Command failed: git push\nrepair-test-lost — push refused.\nThe repair took what a test asks: test/repair.test.ts: expected true to be false'); } });
    const reason = endAfterShip(end, result).reason;
    if (!result.line.includes('test/repair.test.ts') || !result.line.includes('expected true to be false'))
      return simWorldFailure(`shipping failure lost diagnostic: ${result.line}`);
    if (!reason.includes('test/repair.test.ts') || !reason.includes('expected true to be false'))
      return simWorldFailure(`end reason lost diagnostic: ${reason}`);
    // source: src/worker/capsule-ship-to-hq.ts (existing 200-character diagnostic cap).
    if (result.line.length > 'ship-to-hq failed: '.length + 200 || reason.length > 'done · ship-to-hq failed: '.length + 200)
      return simWorldFailure('diagnostic was not bounded');
    if (result.branch !== null || calls.some(call => call.startsWith('update-ref')))
      return simWorldFailure('refusal published a branch');
    const ordinary = shipLocal({ ...input, beforeShip: () => { throw new Error('ordinary refusal\nsecond line'); } });
    if (ordinary.line !== 'ship-to-hq failed: ordinary refusal') return simWorldFailure(`ordinary failure changed: ${ordinary.line}`);
    ctx.recorder.event('repair-refused', { failure: result.line, reason });
    return { ok: true };
  },
}];
