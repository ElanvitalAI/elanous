// NEW-RATCHET-ALONE. S: main gains one always-run test (12-25 01:22, #55796). Q: does every young GREEN go back for all of them? It did: 24 of the 32 cars of
// four departures, 11 minutes each, 71 of 72 green again. A: that file alone runs on the merged tree and its red still stops the PR; no answer in time and it
// runs after the landing. Observation: the job's `only`, `train.landed-check`. Decision: the carry door. Recovery: landed-red.ts takes the PR back.
// Real: the carry door, the desk's store, the check program, the pass after landing. Given: a small repository and which server ran the check.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cheapChecks } from '../../../kit/gate-desk/cheap-check.js';
import type { Job } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { landedRedPass } from '../../../land-graph/train/landed-red-live.js';
import type { SimWorldScenario } from '../types.js';
import { world } from './receipt-carry-reads.js';

const LIST = 'graphs/policies/always-ratchets.yaml', NEW = 'scripts/ratchets/new-form.test.ts', MIN = 60_000;
/** The PR of the world writes 'pr' into src/part.ts; `word` is what the new test does not allow there. */
const ratchet = (word: string) => `import {test,expect} from 'bun:test'; import {readFileSync} from 'node:fs'; test('no new form', () => { expect(readFileSync('src/part.ts','utf8')).not.toContain("'${word}'"); });`;

function setup(root: string, more: Record<string, string> = {}) {
  const w = world(root), listed = w.commit({ [LIST]: 'schema: 1\ntests:\n  - scripts/ratchets/*.test.ts\n' }, w.base);
  w.git('checkout', '-qf', '--detach', listed); w.git('merge', '-q', '--no-edit', w.head);
  const head = Object.keys(more).length ? w.commit(more) : w.git('rev-parse', 'HEAD'), store = liveDeskStore(root), jobs = () => store.list('cheap-check-');
  const gains = (word: string) => w.commit({ [NEW]: ratchet(word) }, listed);
  const ask = (main: string, at: number, waitingMax = 20) => cheapChecks(store, loadJobKinds(), main, [{ pr: 1, head }], at,
    { repo: w.repo, stateRoot: root, maxAgeMs: 30 * MIN, readsLater: true, front: true, gained: { waitMs: 3 * MIN, waitingMax } });
  const end = (job: Job, at: number, failures: string[]) => {
    const receiptPath = join(root, `${job.key}.json`), rc = Number(failures.length > 0), time = new Date(at).toISOString();
    writeFileSync(receiptPath, JSON.stringify({ key: job.key, attempt: job.attempt, head: job.params.head, main: job.params.main, rc, verdict: rc ? 'RED' : 'GREEN', failures }));
    store.write({ ...job, host: 'sim', status: 'done', endedAt: time, updatedAt: time, result: { rc, receiptPath, outTail: failures.join(' ') } } as Job);
  };
  const now = Date.now(); ask(listed, now - 10 * MIN); end(jobs()[0]!, now - 9 * MIN, []);
  const small = (main: string) => jobs().find(j => j.params.main === main);
  return { w, head, listed, store, jobs, gains, ask, end, small, now };
}

async function alone(root: string) {
  const seen = (dir: string, word: string) => {
    const s = setup(join(root, dir)), main = s.gains(word), first = s.ask(main, s.now), job = s.small(main)!;
    s.w.git('checkout', '-qf', '--detach', s.head);
    const failures = s.w.check(main, job.params.only, s.head); s.end(job, s.now + MIN, failures);
    return [first.verdict, job.params.only, failures, s.ask(main, s.now + 2 * MIN).verdict];
  };
  return { 'like #55807': seen('green', 'nothing here'), 'like #55756': seen('red', 'pr') };
}

async function noAnswer(root: string) {
  const out: Record<string, unknown> = {};
  const s = setup(join(root, 'late')), main = s.gains('pr'); s.ask(main, s.now);
  s.store.write({ ...s.small(main)!, status: 'running' } as Job);
  const two = s.ask(main, s.now + 2 * MIN), four = s.ask(main, s.now + 4 * MIN);
  out.waits = [two.verdict, four.verdict, s.small(main)!.status];
  out.provenance = [four.deskGreen?.[1]?.main === s.listed, four.deskGreen?.[1]?.job === s.jobs().find(j => j.params.main === s.listed)?.key, four.deskGreen?.[1]?.gainedJob === s.small(main)?.key];
  const answered = setup(join(root, 'answered')), ma = answered.gains('nothing'); answered.ask(ma, answered.now);
  answered.end(answered.small(ma)!, answered.now + MIN, []);
  const answer = answered.ask(ma, answered.now + 2 * MIN);
  out.answered = [answer.verdict, answer.deskGreen?.[1]?.main === answered.listed, answer.deskGreen?.[1]?.gainedJob === answered.small(ma)?.key];
  const lost = setup(join(root, 'lost')), m2 = lost.gains('pr'); lost.ask(m2, lost.now);
  lost.store.write({ ...lost.small(m2)!, status: 'failed', endedAt: new Date(lost.now).toISOString() } as Job); out.lost = lost.ask(m2, lost.now + MIN).verdict;
  const full = setup(join(root, 'full')), m3 = full.gains('pr'); out.full = [full.ask(m3, full.now, 0).verdict, full.jobs().length];
  // it landed without that answer: the new test runs on the merged commit
  s.w.git('checkout', '-qf', '--detach', main); s.w.git('merge', '-q', '--squash', s.head); s.w.git('commit', '-qm', 'part (#1)');
  const merged = s.w.git('rev-parse', 'HEAD'), dir = join(root, 'late'); s.w.git('update-ref', 'refs/remotes/origin/main', merged);
  mkdirSync(join(dir, 'land-graph'), { recursive: true }); const ledgerFile = join(dir, 'land-graph/train.jsonl');
  writeFileSync(ledgerFile, JSON.stringify({ at: new Date(s.now).toISOString(), event: 'individual.landed', pr: 1, head: s.head, mergeSha: merged, deskGreen: four.deskGreen?.[1] }) + '\n');
  await landedRedPass({ stateRoot: dir, repo: s.w.repo, ledgerFile }, s.now + MIN, { tell: () => {} });
  const after = s.jobs().find(j => j.params.head === merged)!;
  out.after = after?.params.only?.split(' ').includes(NEW);
  s.end(s.small(main)!, s.now + 2 * MIN, [`${NEW} > no new form`]);
  await landedRedPass({ stateRoot: dir, repo: s.w.repo, ledgerFile }, s.now + 3 * MIN, { tell: () => {} });
  const reports = join(dir, 'land-graph', 'test-reports');
  out.lateRed = existsSync(reports) && readdirSync(reports).some(file => JSON.parse(readFileSync(join(reports, file), 'utf8')).tests.includes(`${NEW} > no new form`));
  s.end(after, s.now + 3 * MIN, []);
  await landedRedPass({ stateRoot: dir, repo: s.w.repo, ledgerFile }, s.now + 4 * MIN, { tell: () => {} });
  out.verdict = JSON.parse(readFileSync(join(dir, 'land-graph', 'landed-checks.json'), 'utf8'))[merged];
  return out;
}

async function first(root: string) {
  const only = (dir: string, file: string) => { const s = setup(join(root, dir), { [file]: 'export const x = 1;\n' }), main = s.gains('pr'); s.ask(main, s.now); return [s.small(main)!.params.only ?? 'everything', s.ask(main, s.now + 9 * MIN).verdict]; };
  return { gate: only('gate', 'src/land-graph/x.ts'), secret: only('secret', 'src/kit/vault/x.ts') };
}

const scene = (id: string, title: string, run: (root: string) => Promise<unknown>, want: unknown): SimWorldScenario => ({ id, title, async run(ctx) {
  const root = join(ctx.universeRoot, id); mkdirSync(root, { recursive: true });
  const got = await run(root); ctx.recorder.event('land.new-ratchet-alone', { id, got });
  assert.deepEqual(got, want); return { ok: true };
} });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('NEW-RATCHET-ALONE', 'Main gains one always-run test: only that file runs again for a GREEN head, and its red stops the PR', alone,
    { 'like #55807': ['unmeasured', `gained ${NEW}`, [], 'green'], 'like #55756': ['unmeasured', `gained ${NEW}`, [`${NEW} > no new form`], 'red'] }),
  scene('NEW-RATCHET-NO-ANSWER', 'No answer within three minutes, a lost check or no room: the PR lands and the new test runs on the merged commit', noAnswer,
    { waits: ['unmeasured', 'green', 'running'], provenance: [true, true, true], answered: ['green', true, true], lost: 'green', full: ['green', 1], after: true, lateRed: true, verdict: 'red' }),
  scene('NEW-RATCHET-GUARDED-FIRST', 'Gate and secret files run what they ran before, before the landing, however long it takes', first,
    { gate: ['everything', 'unmeasured'], secret: ['ratchets', 'unmeasured'] }),
];
