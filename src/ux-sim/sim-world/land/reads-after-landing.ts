// READS-AFTER-LANDING. S: a GREEN of the desk is twenty minutes old and main took ten PRs since. Q: main moved on none of the PR's own files, only on a file
// its test reads: is it measured again? It was, and main had moved once more when that ended (#51905: GREEN on 20 mains, never landed). A: it lands, as in the
// hand line; its tests run on the merged commit right after, and a red goes the way of every red of main: a goal, a second server, a revert.
// Observation: `train.landed-check`. Decision: own files, kind of files, the value. Recovery: landed-red.ts; the third revert puts the old rule back by itself.
// Real: the carry door, the pass after landing, the desk's store, the value ledger. Given: a small repository, the desk's answer, the reverts.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cheapChecks } from '../../../kit/gate-desk/cheap-check.js';
import type { Job } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { carryReceipt, READS_LATER_KEY } from '../../../kit/receipt-carry/index.js';
import { individualLane } from '../../../land-graph/train/individual.js';
import { landedRedPass } from '../../../land-graph/train/landed-red-live.js';
import { livePorts, trainPolicyReader, type LivePaths } from '../../../land-graph/train/live.js';
import type { Car } from '../../../land-graph/train/plan.js';
import type { SimWorldScenario } from '../types.js';
import { POOL, world } from './receipt-carry-reads.js';

const TEST = 'src/decide.test.ts', MIN = 60_000;
const value = (root: string, key: string, v: number | string) => setOpsValue({ key, value: v, by: 'OP', why: 'scene' }, { stateRoot: root, now: new Date() });

async function carry(root: string) {
  const w = world(root), said = (to: string, head = w.head, readsLater = true) => {
    const d = carryReceipt({ repo: w.repo, stateRoot: root, pr: 1, kind: 'cheap-check', oldHead: head, newHead: head, readsLater, mainRange: { from: w.base, to } });
    return [d.verdict, ...(d.evidence.readsLater ?? [])].join(' ');
  };
  const read = w.commit({ [POOL]: 'export const fits = () => true;' }, w.base), own = w.commit({ 'src/part.ts': "export const part = 'other';\n" }, w.base);
  const gate = w.commit({ 'src/land-graph/x.ts': 'export const x = 1;' }, w.head), kept = w.commit({ 'src/kit/vault/x.ts': 'export const x = 1;' }, w.head);
  const got = { read: said(read), own: said(own), gate: said(read, gate), kept: said(read, kept), train: said(read, w.head, false), off: '', rides: [] as boolean[] };
  // the same question at the merge step: checked with others it is measured again, checked alone it lands
  const live = livePorts(trainPolicyReader(root)(), { stateRoot: root, repo: w.repo, ledgerFile: join(root, 'train.jsonl') } as unknown as LivePaths, () => {});
  got.rides = [live.covers!({ pr: 1, head: w.head } as Car, w.base, read), live.covers!({ pr: 1, head: w.head } as Car, w.base, read, true)];
  await value(root, READS_LATER_KEY, 0); got.off = said(read);
  return got;
}

/** #7 landed by the system five minutes ago. Then the desk answers. */
async function after(root: string) {
  const w = world(root), out: Record<string, unknown> = {}, now = Date.now();
  w.git('checkout', '-qf', w.base); w.git('merge', '-q', '--squash', w.head); w.git('commit', '-qm', 'part (#7)');
  const merged = w.git('rev-parse', 'HEAD'); w.git('update-ref', 'refs/remotes/origin/main', merged);
  mkdirSync(join(root, 'land-graph'), { recursive: true }); const ledgerFile = join(root, 'land-graph/train.jsonl'), paths = { stateRoot: root, repo: w.repo, ledgerFile };
  writeFileSync(ledgerFile, JSON.stringify({ at: new Date(now - 5 * MIN).toISOString(), event: 'individual.landed', pr: 7, head: w.head, mergeSha: merged }) + '\n');
  const store = liveDeskStore(root), jobs = () => store.list('cheap-check-'), pass = (min: number) => landedRedPass(paths, now + min * MIN, { tell: () => {} });
  await pass(0);
  // the first server gives no result: it is asked again
  store.write({ ...jobs()[0]!, status: 'failed', endedAt: new Date(now).toISOString() } as unknown as Job); await pass(1.1); out.askedAgain = [jobs()[0]!.status, readFileSync(ledgerFile, 'utf8').includes('landed-check')]; await pass(2.2);
  const [job] = jobs();
  out.asked = jobs().map(j => [j.params.head === merged, j.params.main === w.base, j.params.only]);
  const red = `${TEST} > placed`, receiptPath = join(root, 'answer.json');
  writeFileSync(receiptPath, JSON.stringify({ key: job!.key, attempt: job!.attempt, head: merged, main: w.base, rc: 1, verdict: 'RED', failures: [red] }));
  store.write({ ...job!, status: 'done', host: 'server-1', endedAt: new Date(now).toISOString(), result: { rc: 1, outTail: red, receiptPath } } as unknown as Job);
  await pass(3.4); await pass(4.6);
  const inbox = join(root, 'land-graph/test-reports');
  out.reported = readdirSync(inbox).map(f => (JSON.parse(readFileSync(join(inbox, f), 'utf8')) as { tests: string[] }).tests);
  out.rows = readFileSync(ledgerFile, 'utf8').split('\n').filter(l => l.includes('landed-check')).map(l => (JSON.parse(l) as { verdict: string }).verdict);
  out.jobs = jobs().length;
  return out;
}

/** #8 brings code no test names, with a space at the end of a line; the policy asks for a far scene by its path. #9 is a document. #10 breaks the policy. */
async function scenes(root: string) {
  const w = world(root), now = Date.now(), FAR = 'apps/far/boot.test.ts', POLICY = 'graphs/policies/path-required-scenes.yaml';
  const rule = `schema: 1\nrules:\n  - id: boot\n    paths: [src/]\n    scenes: [${FAR}]\n`;
  const shas = [w.commit({ [FAR]: 'export {};\n', [POLICY]: rule }, w.base)];
  shas.push(w.commit({ 'src/lonely.ts': 'export const lonely = 1; \n' }, shas[0]!), '', '');
  shas[2] = w.commit({ 'docs/note.md': 'a note\n' }, shas[1]!); shas[3] = w.commit({ [POLICY]: 'schema: 2\n', 'src/lonely.ts': 'export const lonely = 2;\n' }, shas[2]!);
  w.git('update-ref', 'refs/remotes/origin/main', shas[3]!);
  mkdirSync(join(root, 'land-graph'), { recursive: true }); const ledgerFile = join(root, 'land-graph/train.jsonl');
  writeFileSync(ledgerFile, [8, 9, 10].map((pr, i) => JSON.stringify({ at: new Date(now - 5 * MIN).toISOString(), event: 'individual.landed', pr, head: shas[i + 1], mergeSha: shas[i + 1] })).join('\n') + '\n');
  const store = liveDeskStore(root), jobs = () => store.list('cheap-check-'), pass = (min: number) => landedRedPass({ stateRoot: root, repo: w.repo, ledgerFile }, now + min * MIN, { tell: () => {} });
  await pass(0); const asked = jobs().map(j => [j.params.pr, j.params.only]);
  const red = `${FAR} > the app starts`, receiptPath = join(root, 'answer.json'), job = jobs()[0]!;
  writeFileSync(receiptPath, JSON.stringify({ key: job.key, attempt: job.attempt, head: shas[1], main: shas[0], rc: 1, verdict: 'RED', failures: [red] }));
  store.write({ ...job, status: 'done', host: 'server-1', endedAt: new Date(now).toISOString(), result: { rc: 1, outTail: red, receiptPath } } as unknown as Job);
  await pass(1.1); const inbox = join(root, 'land-graph/test-reports');
  const rows = readFileSync(ledgerFile, 'utf8').split('\n').filter(l => l.includes('landed-check')).map(l => JSON.parse(l) as Record<string, unknown>).sort((a, b) => Number(a.pr) - Number(b.pr));
  return { asked, rows: rows.map(r => [r.pr, r.verdict, r.scenes ?? '', r.whitespace ?? 0, r.untested ?? false, r.scenesUnread ? 'unread' : '']),
    reported: readdirSync(inbox).map(f => (JSON.parse(readFileSync(join(inbox, f), 'utf8')) as { tests: string[] }).tests) };
}

/** Three of the last landings were taken back: the old rule returns and the system goes on. Three more: it stops. */
async function back(root: string) {
  const w = world(root), now = Date.now(), ledgerFile = join(root, 'land-graph/train.jsonl'), told: string[] = [];
  assert.ok((await value(root, 'land-train.yaml#system_share_pct', 60)).ok);
  const rows: string[] = [], cases: Record<string, unknown> = {};
  const state = async (from: number, at: number) => {
    for (let pr = from; pr < from + 3; pr++) {
      w.git('commit', '-q', '--allow-empty', '-m', `x (#${pr})`); const sha = w.git('rev-parse', 'HEAD');
      rows.push(JSON.stringify({ at: new Date(at - MIN).toISOString(), event: 'individual.landed', pr, head: sha, mergeSha: sha }));
      cases[pr] = { pr, at: at - MIN, tests: {}, reverted: true, closed: true };
    }
    mkdirSync(join(root, 'land-graph'), { recursive: true }); writeFileSync(ledgerFile, rows.join('\n') + '\n');
    const book = join(root, 'land-graph/landed-red.json'); let old = {};
    try { old = JSON.parse(readFileSync(book, 'utf8')); } catch { /* the first time */ }
    writeFileSync(book, JSON.stringify({ ...old, cases }));
    await landedRedPass({ stateRoot: root, repo: w.repo, ledgerFile }, at, { tell: l => { told.push(l.split(':')[0]!); } });
    return [opsNumber(READS_LATER_KEY, root), trainPolicyReader(root)().systemSharePct];
  };
  return { first: await state(100, now), again: await state(200, now + 10 * MIN), told };
}

/** GREEN-WAITS-FOR-ITS-LANE: main moved on a file the test of #1 reads and on #2's own file; both are GREEN for the old main. On the same main both
 *  may board the shared train too. */
async function whileBusy(root: string) {
  const w = world(root), out: Record<string, unknown> = {}, at = Date.now() - 10 * MIN, ended = new Date(at).toISOString(), heads = [w.head, w.commit({ [POOL]: 'export const fits = () => 2;' }, w.base)];
  const store = liveDeskStore(root), jobs = (pr: number) => store.list('cheap-check-').filter(j => j.params.pr === String(pr));
  const cars = heads.map((head, i): Car => {
    const pr = i + 1, receipt = join(root, 'PREGATE-GREEN', `${pr}-${head.slice(0, 12)}-sim`); mkdirSync(receipt, { recursive: true });
    writeFileSync(join(receipt, 'receipt.json'), JSON.stringify({ pr, head, status: 'GATES_PASS_REVIEW_REQUIRED' }));
    return { pr, head, receipt, files: [pr === 1 ? 'src/part.ts' : POOL], changedLines: 1, priorRefusals: 0 };
  });
  cheapChecks(store, loadJobKinds(), w.base, cars, at);
  for (const { pr } of cars) {
    const job = jobs(pr)[0]!, receiptPath = join(root, `${pr}.json`);
    writeFileSync(receiptPath, JSON.stringify({ key: job.key, attempt: job.attempt, head: job.params.head, main: w.base, rc: 0, verdict: 'GREEN', failures: [] }));
    store.write({ ...job, status: 'done', endedAt: ended, updatedAt: ended, result: { rc: 0, receiptPath, outTail: '' } });
  }
  const policy = trainPolicyReader(root)(), live = livePorts(policy, { stateRoot: root, repo: w.repo, ledgerFile: join(root, 'train.jsonl') } as unknown as LivePaths, () => {});
  const lane = individualLane({ ...live, ledger: () => {}, history: () => [{ at: new Date(at - 60 * MIN).toISOString(), event: 'train.landed' }], fast: { ...live.fast!, cut: () => false } }, root);
  const moved = w.commit({ [POOL]: 'export const fits = () => true;' }, w.base);
  for (const [name, main, busy] of [['same main, busy', w.base, true], ['free', moved, false], ['busy', moved, true]] as const) {
    w.git('update-ref', 'refs/remotes/origin/main', main); const waits = lane.unmeasured(cars, policy, busy);
    out[name] = cars.map(({ pr }) => [waits.has(pr) ? waits.get(pr) ? 'measured again' : 'stands in the line' : 'boards', jobs(pr).length]);
  }
  return out;
}

const scene = (id: string, title: string, run: (root: string) => Promise<unknown>, want: unknown): SimWorldScenario => ({ id, title, async run(ctx) {
  const root = join(ctx.universeRoot, id); mkdirSync(root, { recursive: true });
  const got = await run(root); ctx.recorder.event('land.reads-after-landing', { id, got });
  return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: `${id} differs`, diff: JSON.stringify({ got, want }) };
} });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('READS-AFTER-LANDING', 'Main moved only on a file the tests read: one PR lands; its own file, gate or secret code, a train or the value 0 measure it first', carry,
    { read: `carry ${TEST}`, own: 'rerun', gate: 'rerun', kept: 'rerun', train: 'rerun', off: 'rerun', rides: [false, true] }),
  scene('READS-AFTER-LANDING-CHECK', 'The tests of a landed PR run once on its merged commit, and a red is handed to the list of reds of main once', after,
    { askedAgain: ['queued', false], asked: [[true, true, `landed ${TEST} src/part.test.ts`]], reported: [[`${TEST} > placed`]], rows: ['red'], jobs: 1 }),
  scene('READS-AFTER-LANDING-SCENES', 'The scene a path asks for runs after the landing and its red is handed on; whitespace and code without a test are counted', scenes,
    { asked: [['8', 'landed apps/far/boot.test.ts']], rows: [[8, 'red', ['apps/far/boot.test.ts'], 1, true, ''], [9, 'green', '', 0, false, ''], [10, 'green', '', 0, true, 'unread']], reported: [['apps/far/boot.test.ts > the app starts']] }),
  scene('READS-AFTER-LANDING-TIGHTENS', 'More than two reverts put the old rule back and leave the system landing; as many again stop it', back,
    { first: [0, 60], again: [0, 0], told: ['The system measures every PR again before it lands', 'The system lands nothing more'] }),
  scene('GREEN-WAITS-FOR-ITS-LANE', 'While the lane is busy a young GREEN it lands as it is stands in the line and no new check is ordered; one main took over is measured again', whileBusy,
    { 'same main, busy': [['boards', 1], ['boards', 1]], free: [['boards', 1], ['measured again', 2]], busy: [['stands in the line', 1], ['measured again', 2]] }),
];
