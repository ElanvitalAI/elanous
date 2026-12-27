// RECEIPT-CROSSES-CHECK-KINDS. S: the big check of a head is GREEN. C: on 12-24 the landing check measured 199 such heads from the start and 194 were GREEN again.
// Q: when does the big check answer? A: main changed nothing the change touches. Tests beside the change it did not run go first, alone, and their red stops the PR.
// Observation: the desk's jobs, `deskGreen`. Decision: receipt-carry. Recovery: more than two new reds in twenty such landings write the value 0 and DIRECTOR is told.
// Real: the receipt folder, the carry door, the desk's store, the check program, the pass after landing, the value ledger. Given: a small repository and its receipts.
import assert from 'node:assert/strict';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cheapChecks } from '../../../kit/gate-desk/cheap-check.js';
import type { Job } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { BIG_GREEN_KEY, bigGreen, bigRedAt } from '../../../land-graph/train/big-green.js';
import { FAST_CHECKS } from '../../../land-graph/train/fast-lane.js';
import { landedRedPass } from '../../../land-graph/train/landed-red-live.js';
import { landingVerdict, type LivePaths } from '../../../land-graph/train/live.js';
import { landOwned } from '../../../land-graph/train/system-share.js';
import type { SimWorldScenario } from '../types.js';
import { world } from './receipt-carry-reads.js';

const MIN = 60_000, BESIDE = 'src/price.test.ts', NEW = 'scripts/ratchets/new-form.test.ts';
const PRICE = { 'src/price.ts': 'export const price = 2;\n', [BESIDE]: "import {test,expect} from 'bun:test'; import {price} from './price.js'; import {limit} from './limit.js'; test('under the limit', () => { expect(price <= limit).toBe(true); });" };

function setup(root: string, o: { files?: Record<string, string>; ran?: string[]; ageMin?: number; steps?: string[]; desk?: boolean } = {}) {
  const w = world(root), files = o.files ?? PRICE;
  const from = w.commit({ 'src/limit.ts': 'export const limit = 3;\n', 'src/price.ts': 'export const price = 1;\n', 'graphs/policies/always-ratchets.yaml': 'schema: 1\ntests:\n  - scripts/ratchets/*.test.ts\n' }, w.base);
  const head = w.commit(files, from), store = liveDeskStore(root), now = Date.now(), dir = join(root, 'RES/evidence/PREGATE-GREEN', `1-${head.slice(0, 12)}-sim`);
  mkdirSync(dir, { recursive: true });
  const steps = (o.steps ?? ['merge-main', 'rules-and-ratchets', 'focused', 'changed-tsc']).map(name => ({ name, exit: 0 }));
  writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ schema: 1, tool: 'A161', pr: 1, head, base: from, ...(o.desk ? { measuredMain: from } : { originMain: from, mainMerged: true }), host: 'sim', status: 'LIGHT_PASS_NOT_FULL_GATE', failure: null, focused: o.ran ?? [BESIDE], steps }));
  const car = { pr: 1, head, files: Object.keys(files) };
  const ask = (main: string, at = now) => cheapChecks(store, loadJobKinds(), main, [car], at,
    { repo: w.repo, stateRoot: root, maxAgeMs: 360 * MIN, ageBounded: true, big: c => bigGreen(root, c, at), redAt: c => bigRedAt(root, c, at), readsLater: true, front: true, gained: { waitMs: 3 * MIN, waitingMax: 20 } });
  /** The big check of the same head says RED, so many minutes after (or before) its GREEN. */
  const red = (minutes: number) => { const at = join(root, 'RES/evidence/PREGATE-RED', `1-${head.slice(0, 12)}-other`), file = join(at, 'receipt.json'), when = new Date(now + minutes * MIN);
    mkdirSync(at, { recursive: true }); writeFileSync(file, '{}'); utimesSync(file, when, when); };
  const jobs = () => store.list('cheap-check-');
  const end = (job: Job, failures: string[]) => {
    const receiptPath = join(root, `${job.key}.json`), rc = Number(failures.length > 0), time = new Date(now + MIN).toISOString();
    writeFileSync(receiptPath, JSON.stringify({ key: job.key, attempt: job.attempt, head: job.params.head, main: job.params.main, rc, verdict: rc ? 'RED' : 'GREEN', failures }));
    store.write({ ...job, host: 'sim', status: 'done', endedAt: time, updatedAt: time, result: { rc, receiptPath, outTail: failures.join(' ') } } as Job);
  };
  /** The desk's job runs for real. */
  const measure = (main: string) => { const job = jobs()[0]!, failures = w.check(main, job.params.only, head); end(job, failures); return [job.params.only ?? 'everything', failures, ask(main, now + 2 * MIN).verdict]; };
  return { w, root, from, head, now, ask, jobs, end, measure, red, moves: (more: Record<string, string>) => w.commit(more, from) };
}

function answers(root: string) {
  const out: Record<string, unknown> = {}, at = (name: string, o?: Parameters<typeof setup>[1]) => setup(join(root, name), o);
  const elsewhere = { 'src/other.ts': 'export const other = 2;\n' };
  const a = at('elsewhere'), first = a.ask(a.moves(elsewhere)); out.elsewhere = [first.verdict, a.jobs().length, first.deskGreen?.[1]?.main === a.from, first.deskGreen?.[1]?.job.startsWith('pregate-1-')];
  const k = at('desk', { desk: true, steps: ['diff-check', 'focused', 'changed-tsc', 'public-imports', 'ratchet'] }); out.deskReceipt = [k.ask(k.moves(elsewhere)).verdict, k.jobs().length];
  const r = at('reads'), tight = r.moves({ 'src/limit.ts': 'export const limit = 1;\n' }); out.testReadsIt = [r.ask(tight).verdict, r.jobs().length]; // it runs after the landing, as with every GREEN
  const many = (s: ReturnType<typeof setup>) => { let sha = s.moves(elsewhere); for (let i = 0; i < 151; i++) sha = s.w.git('commit-tree', `${sha}^{tree}`, '-p', sha, '-m', 'x'); return sha; };
  const y = at('far'); out.far = [y.ask(many(y)).verdict, y.jobs().length];
  const l = at('left', { ran: [] }), wide = l.moves(elsewhere); l.ask(wide); out.leftOutGreen = l.measure(wide);
  const l2 = at('left-red', { ran: [] }), low = l2.moves({ 'src/limit.ts': 'export const limit = 1;\n' }); l2.ask(low); out.leftOutRed = l2.measure(low);
  const n = at('ratchet'), gained = n.moves({ [NEW]: "import {test} from 'bun:test'; test('ok', () => {});" }); n.ask(gained); out.newRatchet = n.measure(gained);
  const waits = (s: ReturnType<typeof setup>, main: string) => [s.ask(main).verdict, s.jobs()[0]?.params.only ?? 'everything'];
  const f = at('same-file'); out.sameFile = waits(f, f.moves({ 'src/price.test.ts': 'export {};\n' }));
  const g = at('gate', { files: { 'src/land-graph/x.ts': 'export const x = 1;\n' }, ran: [] }); out.gate = waits(g, g.moves(elsewhere));
  const q = at('gate-far', { files: { 'src/land-graph/x.ts': 'export const x = 1;\n' } }); cheapChecks(liveDeskStore(join(root, 'gate-far')), loadJobKinds(), q.from, [{ pr: 1, head: q.head }], q.now); q.end(q.jobs()[0]!, []); out.gateFar = [q.ask(many(q), q.now + 2 * MIN).verdict, q.jobs()[0]!.params.only ?? 'everything'];
  const s = at('secret', { files: { 'src/kit/vault/x.ts': 'export const x = 1;\n' }, ran: [] }); out.secret = waits(s, s.moves(elsewhere));
  const t = at('no-tests-ran', { steps: ['merge-main', 'rules-and-ratchets'] }); out.partOfACheck = waits(t, t.moves(elsewhere));
  const bigRed = (name: string, minutes: number) => { const x = at(name); x.red(minutes); return waits(x, x.moves(elsewhere)); };
  out.bigRedAfter = bigRed('red-after', 5); out.bigRedBefore = bigRed('red-before', -5)[0];
  const v = at('landing-green-big-red'); cheapChecks(liveDeskStore(join(root, 'landing-green-big-red')), loadJobKinds(), v.from, [{ pr: 1, head: v.head }], v.now); v.end(v.jobs()[0]!, []); v.red(5); out.bigRedAfterLandingGreen = waits(v, v.moves(elsewhere));
  const d = at('red-stands'), m = d.moves(elsewhere); d.w.git('checkout', '-qf', '--detach', d.head);
  cheapChecks(liveDeskStore(join(root, 'red-stands')), loadJobKinds(), d.from, [{ pr: 1, head: d.head }], d.now); d.end(d.jobs()[0]!, [`${BESIDE} > under the limit`]); out.landingRedFirst = [d.ask(m, d.now + 2 * MIN).verdict, d.jobs()[0]!.params.only ?? 'everything'];
  return out;
}

/** The last door before the merge reads the same GREEN the ride was answered with. Given: the merge itself. */
async function lastDoor(root: string) {
  const out: Record<string, unknown> = {};
  const door = async (name: string, on: 0 | 1, more: (s: ReturnType<typeof setup>) => void = () => {}, o?: Parameters<typeof setup>[1]) => {
    const at = join(root, name), s = setup(at, o), main = s.moves({ 'src/other.ts': 'export const other = 2;\n' });
    await setOpsValue({ key: BIG_GREEN_KEY, value: on, by: 'OP', why: 'scene' }, { stateRoot: at, now: new Date(s.now) }); more(s);
    const paths = { stateRoot: at, seatState: at, repo: s.w.repo, ledgerFile: join(at, 'land-graph/train.jsonl') } as unknown as LivePaths, car = { pr: 1, head: s.head, files: Object.keys(o?.files ?? PRICE) } as Parameters<typeof landOwned>[1];
    const r = await landOwned({ ledger: () => {}, land: async () => ({ landed: true, detail: 'merged' }), headVerdict: c => landingVerdict(paths, c) }, car, { main, commit: s.head, checks: FAST_CHECKS } as unknown as Parameters<typeof landOwned>[2]);
    out[name] = r.landed || r.detail.replace(/[0-9a-f]{12}/, 'HEAD');
  };
  const landing = (s: ReturnType<typeof setup>, red: string[]) => { cheapChecks(liveDeskStore(s.root), loadJobKinds(), s.from, [{ pr: 1, head: s.head }], s.now); s.end(s.jobs()[0]!, red); };
  await door('big', 1); await door('off', 0); await door('big-red-later', 1, s => s.red(5)); await door('big-red-before', 1, s => s.red(-5));
  await door('landing-red', 1, s => landing(s, [`${BESIDE} > under the limit`])); await door('secret', 1, undefined, { files: { 'src/kit/vault/x.ts': 'export const x = 1;\n' } });
  return out;
}

/** So many landings on a big GREEN were red right after it. */
async function back(root: string, count: number) {
  const w = world(root), now = Date.now(), land = join(root, 'land-graph'), ledgerFile = join(land, 'train.jsonl'), told: string[] = [], rows: string[] = [], seen: Record<string, string> = {};
  await setOpsValue({ key: BIG_GREEN_KEY, value: 1, by: 'OP', why: 'scene' }, { stateRoot: root, now: new Date(now) });
  for (let pr = 1; pr <= 4; pr++) {
    w.git('commit', '-q', '--allow-empty', '-m', `x (#${pr})`); const sha = w.git('rev-parse', 'HEAD'), at = new Date(now - 300 * MIN + pr).toISOString();
    rows.push(JSON.stringify({ at, event: 'train.big-green-used', pr, head: sha }), JSON.stringify({ at, event: 'individual.landed', pr, head: sha, mergeSha: sha })); seen[sha] = pr <= count ? 'red' : 'green';
  }
  w.git('update-ref', 'refs/remotes/origin/main', 'HEAD'); mkdirSync(land, { recursive: true });
  writeFileSync(ledgerFile, rows.join('\n') + '\n'); writeFileSync(join(land, 'landed-checks.json'), JSON.stringify(seen));
  await landedRedPass({ stateRoot: root, repo: w.repo, ledgerFile }, now, { tell: line => { if (line.includes('big_green_lands')) told.push(line); } });
  return [opsNumber(BIG_GREEN_KEY, root), told.length];
}

const scene = (id: string, title: string, run: (root: string) => unknown, want: unknown): SimWorldScenario => ({ id, title, async run(ctx) {
  const root = join(ctx.universeRoot, id); mkdirSync(root, { recursive: true });
  const got = await run(root); ctx.recorder.event('land.receipt-crosses-kinds', { id, got });
  assert.deepEqual(got, want); return { ok: true };
} });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('RECEIPT-CROSSES-CHECK-KINDS', 'The GREEN big check of a head answers the landing check, except for what it did not run', answers, {
    elsewhere: ['green', 0, true, true], deskReceipt: ['green', 0], testReadsIt: ['green', 0], far: ['green', 0], gateFar: ['unmeasured', 'everything'], leftOutGreen: [`near ${BESIDE}`, [], 'green'], leftOutRed: [`near ${BESIDE}`, [`${BESIDE} > under the limit`], 'red'],
    newRatchet: [`gained ${NEW}`, [], 'green'], sameFile: ['unmeasured', 'everything'], gate: ['unmeasured', 'everything'], secret: ['unmeasured', 'everything'], partOfACheck: ['unmeasured', 'everything'], bigRedAfter: ['unmeasured', 'everything'], bigRedBefore: 'green', bigRedAfterLandingGreen: ['unmeasured', 'everything'], landingRedFirst: ['unmeasured', 'everything'] }),
  scene('RECEIPT-CROSSES-LAST-DOOR', 'A ride the big check answered is not refused at the merge for having no landing check', lastDoor, {
    big: true, off: 'cheap-check row for HEAD is none', 'big-red-later': 'cheap-check row for HEAD is none', 'big-red-before': true, 'landing-red': 'cheap-check row for HEAD is red', secret: 'cheap-check row for HEAD is none' }),
  scene('RECEIPT-CROSSES-GOES-BACK', 'More than two new reds among the last twenty such landings: the old rule is back and DIRECTOR is told', async root => ({ two: await back(join(root, 'two'), 2), three: await back(join(root, 'three'), 3) }),
    { two: [1, 0], three: [0, 1] }),
];
