import assert from 'node:assert/strict';
import { publishRepair } from '../../../land-graph/train/repair-pr.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-918430D81EE5E49257CA-2-REPAIR-PR-PUBLISHED',
  title: 'Main repair publication uses the repair branch and marker',
  async run(ctx) {
    const calls: unknown[] = [];
    const io = {
      open: () => [],
      check: () => { throw Error('unexpected check'); },
      close: () => { throw Error('unexpected close'); },
      push: (branch: string) => { calls.push(['push', branch]); return 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'; },
      create: (branch: string, body: string) => { calls.push(['create', branch, body]); return 42; },
    };
    const result = publishRepair('234071d8bfa84866c36581cb', 'Repair body', io);
    assert.deepEqual(result, { pr: 42, head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
    assert.deepEqual(calls, [
      ['push', 'fleet/main-red-234071d8bfa84866c36581cb'],
      ['create', 'fleet/main-red-234071d8bfa84866c36581cb', '<!-- main-repair:234071d8bfa84866c36581cb -->\nRepair body'],
    ]);
    ctx.recorder.event('repair.publish', { result, calls });
    return { ok: true };
  },
}];
