import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clearWriterWithLease } from '../../../kit/hand-release/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LEASE-CLOSE-RESTORE-CAS-CONSISTENCY-43630FU',
  title: 'Ambiguous writer restoration preserves the lease',
  async run(ctx) {
    const board = join(ctx.universeRoot, 'board'), lease = join(ctx.universeRoot, 'lease');
    writeFileSync(board, 'ZZ-H-07'); writeFileSync(lease, 'open');
    let closes = 0;
    assert.throws(() => clearWriterWithLease(
      { cell: 'C', status: 'yellow', owner: 'TC', writer: 'ZZ-H-07' },
      () => { if (++closes === 1) throw new Error('close EIO'); writeFileSync(lease, 'closed'); },
      () => { writeFileSync(board, ''); return 'swapped'; },
      () => { writeFileSync(board, 'ZZ-H-07'); throw new Error('restore acknowledgement lost'); },
    ), /reconciliation required/);
    assert.equal(readFileSync(board, 'utf8'), 'ZZ-H-07');
    assert.equal(readFileSync(lease, 'utf8'), 'open');
    assert.equal(closes, 1);
    ctx.recorder.event('ambiguous-restore', { writer: 'ZZ-H-07', lease: 'open', closes: 1 });
    return { ok: true };
  },
}];
