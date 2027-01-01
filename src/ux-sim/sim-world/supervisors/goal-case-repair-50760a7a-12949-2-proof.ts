import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { endAfterShip, shipLocal } from '../../../worker/capsule-ship-to-hq.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-50760A7A-12949-2-PROOF',
  title: 'Lost test detail survives wrapped shipping refusals',
  async run(ctx) {
    const end = { state: 'done' as const, turns: 1, sessionId: null, reason: 'done', reply: '' };
    const policy = { env: 'SHIP', value: '1', from: 'a', runtime: 'b', branchPrefix: 'capsule/' };
    const failures: string[] = [];
    for (const where of ['git', 'beforeShip'] as const) {
      for (const format of ['heading', 'separate'] as const) {
        const calls: string[] = [];
        const message = format === 'heading'
          ? 'Command failed: bun hook\nrepair-test-lost — push refused. The repair took what a test asks: sample.test.ts: expect(x).toBe(42);'
          : 'Command failed: bun hook\nrepair-test-lost — push refused.\nThe repair took what a test asks: sample.test.ts: expect(x).toBe(42);';
        const git = (args: readonly string[]) => {
          calls.push(args[0] ?? '');
          if (where === 'git' && args[0] === 'status') throw new Error(message);
          if (args[0] === 'rev-list') return '1';
          if (args[0] === 'rev-parse' && args[1] === 'HEAD') return 'abc';
          return '';
        };
        const result = shipLocal({ id: 'x', goalId: 'G', goal: 'repair', baseSha: 'base', end, policy, git,
          beforeShip: () => { if (where === 'beforeShip') throw new Error(message); } });
        if (result.line !== 'ship-to-hq failed: The repair took what a test asks: sample.test.ts: expect(x).toBe(42);') failures.push(`${where}/${format}: ${result.line}`);
        if (endAfterShip(end, result).reason !== 'done · ship-to-hq failed: The repair took what a test asks: sample.test.ts: expect(x).toBe(42);') failures.push(`${where}/${format}: reason lost detail`);
        if (result.branch !== null || result.head !== null || calls.includes('update-ref')) failures.push(`${where}/${format}: branch published`);
        writeFileSync(join(ctx.universeRoot, `${where}-${format}.json`), JSON.stringify({ result, calls }));
      }
    }
    ctx.recorder.event('shipping-refusal', { failures });
    return failures.length ? simWorldFailure(failures.join(' · ')) : { ok: true };
  },
}];