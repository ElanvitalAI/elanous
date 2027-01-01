import { strict as assert } from 'node:assert';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFailureCommands } from '../../../cli/fail-cli.js';
import { closeFailure, failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FAIL-CLOSE-SAYS-WHY', title: 'An unrelated merged PR needs an explanation',
  async run({ universeRoot: root }) {
    const now = Date.now();
    const pr = (n: number) => ({ number: n, state: 'MERGED', mergedAt: '2026-01-01T00:00:00Z', body: '' });
    const id = recordFailure('A removed path caused this incident', { kind: 'host' }, root, now);
    await assert.rejects(closeFailure(id, 'PR merged #42', root, now + 1, { pr }), /reason/i);
    await assert.rejects(closeFailure(id, 'PR merged #42', root, now + 1, { pr, reason: ' 123 ! ' }), /reason/i);
    assert.equal(failures(root).find(r => r.id === id)?.closed, undefined);
    await assert.rejects(closeFailure(id, 'PR merged #42', root, now + 1, { pr: n => ({ ...pr(n), state: 'OPEN', mergedAt: null }), reason: 'Removed the path' }), /not merged/i);
    assert.equal(failures(root).find(r => r.id === id)?.closed, undefined);
    const reason = 'Removed the path that produced the failure';
    const closed = await closeFailure(id, 'PR merged #42', root, now + 2, { pr, reason });
    assert.equal(closed.status, 'closed');
    assert.ok(closed.proof?.includes(reason));
    assert.ok(!closed.repairPrs?.includes(42));
    // Exercise the actual show command against this same isolated inbox.
    const before = process.env.ELANOUS_STATE_DIR, log = console.log;
    let shown = '';
    try {
      process.env.ELANOUS_STATE_DIR = root;
      console.log = (...args: unknown[]) => { shown += args.join(' '); };
      const program = new Command(); registerFailureCommands(program);
      await program.parseAsync(['node', 'eln', 'fail', 'show', id]);
    } finally { console.log = log; if (before === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = before; }
    assert.ok(shown.includes(reason));
    const linkedId = recordFailure('A linked repair', { kind: 'host' }, root, now + 3);
    const linked = failures(root).find(r => r.id === linkedId)!;
    appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...linked, repairPrs: [43] }) + '\n');
    assert.equal((await closeFailure(linkedId, 'PR merged #43', root, now + 4, { pr })).status, 'closed');
    return { ok: true };
  },
}];
