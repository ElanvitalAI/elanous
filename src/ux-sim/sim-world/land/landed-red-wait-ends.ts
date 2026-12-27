// The real landing pass and desk store run against a synthetic repository and clock.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Job } from '../../../kit/gate-desk/index.js';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { landedRedPass } from '../../../land-graph/train/landed-red-live.js';
import { world } from './receipt-carry-reads.js';
import type { SimWorldScenario } from '../types.js';

const MIN = 60_000;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LANDED-RED-WAIT-ENDS', title: 'Waiting checks expire and later landings are read', async run(ctx) {
    const root = join(ctx.universeRoot, 'waiting'); mkdirSync(root, { recursive: true });
    const w = world(root), store = liveDeskStore(root), now = Date.now();
    const ledgerFile = join(root, 'land-graph', 'train.jsonl'); mkdirSync(join(root, 'land-graph'), { recursive: true });
    w.git('update-ref', 'refs/remotes/origin/main', w.head);
    writeFileSync(ledgerFile, JSON.stringify({ at: new Date(now).toISOString(), event: 'individual.landed', pr: 1, head: w.head, mergeSha: w.head }) + '\n');
    const pass = (at: number) => landedRedPass({ stateRoot: root, repo: w.repo, ledgerFile }, at, { tell: () => {} });
    await pass(now + MIN);
    const first = store.list('cheap-check-').find(j => j.params.head === w.head && j.params.regate?.startsWith('landed-'));
    assert.ok(first, 'first landing must have a pending desk job');
    assert.ok(!['done', 'failed'].includes(first.status));
    const next = w.commit({ 'src/part.ts': "export const part = 'next';\n" });
    writeFileSync(ledgerFile, JSON.stringify({ at: new Date(now + 60 * MIN).toISOString(), event: 'individual.landed', pr: 2, head: next, mergeSha: next }) + '\n', { flag: 'a' });
    await pass(now + 61 * MIN);
    const second = store.list('cheap-check-').find(j => j.params.head === next && j.params.regate?.startsWith('landed-'));
    assert.ok(second, 'next landing must reach the desk');
    const receiptPath = join(root, 'second-receipt.json');
    writeFileSync(receiptPath, JSON.stringify({ key: second.key, attempt: second.attempt, head: second.params.head, main: second.params.main, rc: 0, verdict: 'GREEN', failures: [] }));
    store.write({ ...second, status: 'done', host: 'sim', result: { rc: 0, receiptPath, outTail: '' } } as Job);
    await pass(now + 62 * MIN);
    await pass(now + 63 * MIN);
    const checks = readFileSync(ledgerFile, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(row => row.event === 'train.landed-check').map(row => [row.pr, row.verdict]).sort((a, b) => a[0] - b[0]);
    assert.deepEqual(checks, [[1, 'unmeasured'], [2, 'green']]);
    ctx.recorder.event('land.wait-ends', { checks });
    return { ok: true };
  },
}];
