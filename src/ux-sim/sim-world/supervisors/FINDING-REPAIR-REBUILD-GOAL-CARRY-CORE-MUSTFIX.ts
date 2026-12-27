import { strict as assert } from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import { queuePrRebuild } from '../../../autopilot/runner.js';
import { harnessQueuePath, listHarnessQueue } from '../../../harness/harness-queue.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FINDING-REPAIR-REBUILD-GOAL-CARRY-CORE-MUSTFIX',
  title: 'Rebuild dispatch reconciles old goals and preserves each requested head',
  async run(ctx) {
    const root = ctx.universeRoot;
    const target = { repo: 'fixture/rebuild', cwd: root };
    const policy = { base: 'main', seat: 'OP' };
    const opts = { onBase: (paths: readonly string[]) => paths };
    const dispatch = (head: string, mustFix: string[]) => queuePrRebuild({ number: 7, head, files: ['a.ts'], mustFix }, target, policy, root, opts);
    const first = await dispatch('first-head', []);
    const second = await dispatch('first-head', ['first finding']);
    assert.notEqual(second.id, first.id, 'expected pre-findings queued goal to be replaced');
    let rows = listHarnessQueue({ root });
    assert.equal(rows.some(r => r.id === first.id), false, 'expected stale unlaunched goal removed');
    const firstRow = rows.find(r => r.id === second.id)!;
    assert.ok(firstRow.input.includes('first finding'), `expected first finding, observed ${JSON.stringify(firstRow.input)}`);
    assert.ok(readFileSync(firstRow.launchArgs![2]!, 'utf8').includes(firstRow.input), 'expected the goal file to carry the first goal');
    // A launched row cannot be revoked; retain it while the next head is dispatched.
    writeFileSync(harnessQueuePath(root), JSON.stringify(JSON.parse(readFileSync(harnessQueuePath(root), 'utf8')).map((r: { id: string }) =>
      r.id === second.id ? { ...r, status: 'launched' } : r)));
    const third = await dispatch('second-head', ['second finding']);
    rows = listHarnessQueue({ root });
    const next = rows.find(r => r.id === third.id);
    assert.ok(next, `expected returned second-head row, observed ${JSON.stringify(rows)}`);
    assert.notEqual(third.id, second.id, 'expected different row for new head');
    assert.ok(next.input.includes('second-head') && next.input.includes('second finding') && !next.input.includes('first finding'),
      `expected second head and finding only, observed ${JSON.stringify(next.input)}`);
    assert.ok(readFileSync(next.launchArgs![2]!, 'utf8').includes(next.input), 'expected the goal file to carry the second goal');
    assert.ok(firstRow.input.includes('first-head') && !firstRow.input.includes('second finding'));
    return { ok: true };
  },
}];
