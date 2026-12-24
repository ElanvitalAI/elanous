import assert from 'node:assert/strict';
import { join } from 'node:path';
import { runUnionImplementation, type UnionImplPorts } from '../../../kit/elan-organ/union-impl.js';
import { readUnionReceipts } from '../../../cli/fleet-union-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TEMPLATE-RESULT-ONCE', title: 'A union mission result is collected once',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'once');
    let now = 1000;
    const ports = { now: () => now, decompose: async () => { now = 2500; throw Error('synthetic preparation failed'); },
      autopsy: async () => 'needs-human' } as unknown as UnionImplPorts;
    await runUnionImplementation(root, 'CELL', 'goal', ports, 'run-one');
    await runUnionImplementation(root, 'CELL', 'goal', ports, 'run-one');
    const rows = readUnionReceipts(root).filter(row => row.kind === 'union-impl');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].runId, 'run-one');
    assert.equal(rows[0].status, 'FAIL');
    assert.equal(rows[0].elapsedMs, 1500);
    let clock = 10;
    const skew = { ...ports, now: () => clock, decompose: async () => { clock = 9; throw Error('clock moved backwards'); } };
    await runUnionImplementation(join(ctx.universeRoot, 'skew'), 'CELL', 'goal', skew, 'run-two');
    assert.equal(readUnionReceipts(join(ctx.universeRoot, 'skew'))[0].elapsedMs, null);
    ctx.recorder.event('result-once', { count: rows.length, status: rows[0].status });
    return { ok: true };
  },
}];
