// Synthetic desk: real after-landing pass, git history and desk store; only the desk answers and clock are supplied.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { submit, type Job } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { landedRedPass } from '../../../land-graph/train/landed-red-live.js';
import { world } from './receipt-carry-reads.js';
import type { SimWorldScenario } from '../types.js';

const MIN = 60_000;
function setup(root: string) {
  mkdirSync(root, { recursive: true });
  const w = world(root), store = liveDeskStore(root), now = Date.now(), ledgerFile = join(root, 'land-graph', 'train.jsonl');
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  w.git('update-ref', 'refs/remotes/origin/main', w.head);
  const { job } = submit(store, loadJobKinds(), { kind: 'cheap-check', by: 'land-train', params: { pr: '1', head: w.base, main: w.base, protocol: 'preland-importers-v1', only: 'gained src/part.test.ts' } }, now);
  writeFileSync(ledgerFile, JSON.stringify({ at: new Date(now).toISOString(), event: 'individual.landed', pr: 1, head: w.head, mergeSha: w.head, deskGreen: { main: w.base, job: 'old', gainedJob: job.key } }) + '\n');
  const pass = (at: number) => landedRedPass({ stateRoot: root, repo: w.repo, ledgerFile }, at, { tell: () => {} });
  const end = (j: Job, failures: string[]) => {
    const receiptPath = join(root, `${j.key}.json`), rc = failures.length ? 1 : 0;
    writeFileSync(receiptPath, JSON.stringify({ key: j.key, attempt: j.attempt, head: j.params.head, main: j.params.main, rc, verdict: rc ? 'RED' : 'GREEN', failures }));
    store.write({ ...j, status: 'done', host: 'sim', result: { rc, receiptPath, outTail: '' } } as Job);
  };
  return { w, store, now, job, pass, end, ledgerFile };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LANDED-RED-LATE-SECOND', title: 'Late reds and expired waiting checks', async run(ctx) {
    const root = join(ctx.universeRoot, 'late'), s = setup(root);
    await s.pass(s.now + MIN);
    const merged = s.store.list('cheap-check-').find(j => j.params.regate?.startsWith('landed-'))!;
    assert.ok(merged);
    s.end(merged, ['src/part.test.ts > first']);
    await s.pass(s.now + 2 * MIN);
    s.end(s.job, ['src/part.test.ts > second']);
    await s.pass(s.now + 12 * MIN);
    await s.pass(s.now + 13 * MIN);
    const reports = readdirSync(join(root, 'land-graph', 'test-reports')).flatMap(f => JSON.parse(readFileSync(join(root, 'land-graph', 'test-reports', f), 'utf8')).tests).sort();
    assert.deepEqual(reports, ['src/part.test.ts > first', 'src/part.test.ts > second']);

    const expiredRoot = join(ctx.universeRoot, 'expired'), e = setup(expiredRoot);
    await e.pass(e.now + MIN);
    const next = e.w.commit({ 'src/part.ts': "export const part = 'next';\n" });
    writeFileSync(e.ledgerFile, JSON.stringify({ at: new Date(e.now + 60 * MIN).toISOString(), event: 'individual.landed', pr: 2, head: next, mergeSha: next }) + '\n', { flag: 'a' });
    await e.pass(e.now + 61 * MIN);
    assert.ok(e.store.list('cheap-check-').some(j => j.params.head === next && j.params.regate?.startsWith('landed-')));
    const checks = readFileSync(e.ledgerFile, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(row => row.event === 'train.landed-check');
    assert.deepEqual(checks.map(row => row.verdict), ['unmeasured']);
    ctx.recorder.event('land.late-red-and-expiry', { reports, verdicts: checks.map(row => row.verdict) });
    return { ok: true };
  },
}];
