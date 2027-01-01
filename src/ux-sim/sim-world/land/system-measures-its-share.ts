// SYSTEM-MEASURES-ITS-SHARE. S: a PR boards on a pregate GREEN, and 158 of the newest 200 PRs of 12-24 had none before the hand line landed them. Q: how does a
// new PR of the system's share get to it, and can both lines land it? A: the hand line's question starts the desk's check, its GREEN is the ticket, and each
// head is measured once and merged once, whichever line is first.
// Real: the question, the desk's store and job, the intake, the queue file, boarding, the individual lane with its live check, the merge lock. Given: what the
// check program wrote, GitHub's answers, the merge command (it refuses a PR that is merged, as GitHub does).
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CHEAP_TIMED_OUT, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { registerHandVerdict } from '../../../land-graph/train/hand-compare.js';
import { boardingEnvelope, holdsReceipt, liveGreenSource, resolveCars, systemTakes } from '../../../land-graph/train/live.js';
import { fileQueueStore, parseQueue } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';
import { CHECKS, serve, world } from './canary-doors.js';

const DOC = 50504, TEST = 50505, EDITED = 50507, HAS = 50508, OLD = 50509, MIN = 60_000;
export async function desk(root: string, /** a pregate GREEN for every head */ pregate = false, more: Record<number, string> = {}) {
  mkdirSync(root, { recursive: true }); const w = await world(root, '100', more), t = Date.now(), { stateRoot, ledgerFile } = w.paths, store = () => liveDeskStore(stateRoot);
  if (!pregate) { rmSync(join(stateRoot, 'green'), { recursive: true, force: true }); w.deps.receipt = () => null; }
  const jobs = (pr: number) => store().list('cheap-check-').filter(j => j.params.pr === String(pr));
  const source = liveGreenSource(w.paths, {
    listPrs: async () => Promise.all([...w.heads.keys()].map(n => w.deps.prNow(n))) as never, prNow: async n => await w.deps.prNow(n) as never,
    heads: ns => new Map(ns.map(n => [n, w.heads.get(n)!])), head: n => w.heads.get(n)!,
    view: n => ({ ok: true, stdout: Buffer.from(JSON.stringify({ head: { sha: w.heads.get(n) }, state: 'open', draft: false })) }),
  }, { NODE_ENV: 'test', ELANOUS_STATE_DIR: stateRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_PREGATE_GREEN_DIR: join(stateRoot, 'green') });
  const file = join(w.dir, 'queue'); writeFileSync(file, ''); const queue = fileQueueStore(file);
  return { ...w, t, jobs, store,
    ask: (pr: number, min = 0) => systemTakes(w.paths, pr, w.heads.get(pr)!.slice(0, 12), { ledgerFile, now: t + min * MIN, holds: (n, h) => holdsReceipt(w.deps, w.paths, n, h) }),
    /** The check program ends and leaves its receipt; `age` = minutes ago. */
    ends(pr: number, rc: 0 | 1, age = 0) {
      const job = jobs(pr).at(-1)!, receiptPath = join(w.dir, `${job.key}.json`), ended = new Date(Date.now() - age * MIN).toISOString();
      writeFileSync(receiptPath, JSON.stringify({ key: job.key, attempt: job.attempt, head: job.params.head, main: job.params.main, rc, verdict: rc ? 'RED' : 'GREEN', failures: rc ? ['src/a.test.ts > adds'] : [] }));
      store().write({ ...job, status: 'done', endedAt: ended, updatedAt: ended, result: { rc, receiptPath, outTail: rc ? 'src/a.test.ts > adds' : '' } });
    },
    /** The check program ends without a result. */
    dies(pr: number, why = 'infra cheap-check runner gone') { const job = jobs(pr).at(-1)!, at = new Date().toISOString(); store().write({ ...job, status: 'failed', endedAt: at, updatedAt: at, result: { rc: null, why } }); },
    async board() { await createGreenIntake({ ...source, queue, ledger: r => { appendFileSync(ledgerFile, JSON.stringify({ at: new Date().toISOString(), ...r }) + '\n'); }, ledgerFile }, { cap: 3, windowMs: 60 * MIN, tickMs: 1 }).sweep(); return parseQueue(queue.snapshot()).map(q => q.pr); },
    /** The hand line's own merge of the head it holds. */
    hand: (pr: number) => spawnSync('sh', [join(w.paths.repo, 'direct.sh'), '--pr', String(pr), '--head', w.heads.get(pr)!]).status === 0,
    back: () => (existsSync(ledgerFile) ? readFileSync(ledgerFile, 'utf8') : '').split('\n').filter(l => l.includes('train.handed-back')).map(l => { const r = JSON.parse(l) as Record<string, unknown>; return `${r.pr} ${r.waitedMs} ${r.why}`; }),
  };
}

const CASES: Record<string, (root: string) => Promise<unknown>> = {
  /** The hand line names a head by 12 digits. A line of a test written anew with the same check is no weaker test, and the system has it checked. */
  async shortHead(root) { const w = await desk(root); w.push(EDITED, CHECKS.replace('expect(2)', 'expect(1 + 1)')); return [w.ask(EDITED), w.jobs(EDITED).length]; },
  /** 20 checks wait at the desk, so the question orders no more. A PR without a receipt, or with one that main has passed over, is the hand line's at once; one with
   *  a receipt it can board on stays the system's. One of the 20 starts: the next PR is ordered. */
  async askFew(root) {
    const w = await desk(root, false, { [HAS]: 'docs/notes/has.md', [OLD]: 'docs/notes/old.md' }), base = w.main(); w.clash(OLD); w.ask(DOC); const one = w.jobs(DOC)[0]!;
    for (let i = 1; i < 20; i++) w.store().write({ ...one, key: `cheap-check-sim${i}`, params: { ...one.params, pr: String(60_000 + i) } });
    w.push(EDITED, CHECKS.replace('expect(2)', 'expect(1 + 1)'));
    w.deps.receipt = ((n: number, head: string) => n === HAS || n === OLD ? { dir: join(w.dir, 'has'), head, base, host: 'sim', focused: [], rawDir: w.dir } : null) as never;
    // twenty comparisons of the hand line's results wait too: they take no room from the system's own
    for (let i = 0; i < 20; i++) w.store().write({ ...one, key: `cheap-check-hand${i}`, by: 'hand-line', params: { ...one.params, pr: String(61_000 + i) } });
    const full = [TEST, OLD, HAS].map(pr => [w.ask(pr), w.jobs(pr).length]); w.store().write({ ...one, status: 'running' });
    return [full, w.back(), w.ask(EDITED), w.jobs(EDITED).length];
  },
  /** Three checks of other PRs ran out of time on one server: the question, the question about an aged GREEN and the hand line's comparison all say to leave it. */
  async leavesSlow(root) {
    const w = await desk(root); w.ask(DOC); const one = w.jobs(DOC)[0]!, at = new Date().toISOString(); w.ends(DOC, 0, 31);
    for (let i = 1; i <= 3; i++) w.store().write({ ...one, key: `cheap-check-sim${i}`, params: { ...one.params, pr: String(60_000 + i) }, status: 'failed', host: 'slow', startedAt: at, endedAt: at, updatedAt: at, result: { rc: null, why: CHEAP_TIMED_OUT } });
    w.ask(DOC, 1); w.ask(TEST); const own = w.heads.get(EDITED)!;
    registerHandVerdict({ pr: EDITED, head: own, verdict: 'red', source: 'sim', main: one.params.main!, now: new Date(), samplePct: 100 }, () => ({ store: w.store(), kinds: loadJobKinds(), submit }));
    return [DOC, TEST, EDITED].map(pr => { const j = w.jobs(pr).at(-1)!; return [j.status, j.params.avoid_hosts ?? '']; });
  },
  /** MEASURED-BEFORE-IT-BOARDS: two PRs may board and one has no check for this main. It gives its seat away before the ride, its check goes to the front of the
   *  desk's line, and it rides when that has ended. With the desk full nothing is ordered and it stands in the line:
   *  the look goes on to the one behind it. */
  async boardsMeasured(root) {
    const out: unknown[] = [];
    for (const [full, window] of [[false], [true], [true, 1]] as const) {
      const w = await desk(join(root, `${full}${window ?? ''}`), true); w.ask(DOC); w.ends(DOC, 0); const one = w.jobs(DOC)[0]!;
      if (full) for (let i = 1; i <= 20; i++) w.store().write({ ...one, key: `cheap-check-sim${i}`, params: { ...one.params, pr: String(60_000 + i), front: '1' }, status: 'queued' });
      const r = await serve(w, window ? [TEST, DOC] : [DOC, TEST], { window, lane: 'desk', opens: true, opensOn: 'train.parked', open: () => { const j = w.jobs(TEST).at(-1); if (j?.status !== 'queued') return false; out.push(`front ${j.params.front}`); w.ends(TEST, 0); return true; } });
      out.push([r.events.filter(e => e.event === 'train.take').map(e => (e.prs as number[]).join()), r.merged, r.left, w.jobs(TEST).length]);
    }
    return out;
  },
  /** One check for the head, however often the hand line asks; the GREEN boards and lands. A line somebody wrote is no GREEN. */
  async lands(root) {
    const w = await desk(root), asked = [w.ask(DOC), w.ask(DOC, 2), w.ask(TEST)], checks = w.jobs(DOC).length;
    appendFileSync(w.paths.ledgerFile, JSON.stringify({ at: new Date().toISOString(), event: 'train.hand-verdict', pr: TEST, head: w.heads.get(TEST), verdict: 'green' }) + '\n');
    const before = await w.board(); w.ends(DOC, 0); const boarded = await w.board(), after = w.ask(DOC, 4), r = await serve(w, [], { again: true, lane: 'desk' });
    return { asked, checks, before, boarded, after, merged: r.merged, checksAtTheEnd: w.jobs(DOC).length };
  },
  /** A RED, a desk that cannot be asked, two checks without a result: the hand line has the PR at the next question. An old GREEN boards nothing. */
  async handsBack(root) {
    const red = await desk(join(root, 'red')); red.ask(DOC); red.ends(DOC, 1); const first = red.ask(DOC, 2);
    // main stands still: the same job is asked for twice, and each time the check program ends without a result
    const none = await desk(join(root, 'none')), tries: unknown[] = [];
    for (const min of [0, 2]) { none.ask(DOC, min); none.dies(DOC); tries.push(none.jobs(DOC).map(j => j.attempt)); }
    const twice = none.ask(DOC, 4);
    const late = await desk(join(root, 'late')); late.ask(DOC); late.dies(DOC, CHEAP_TIMED_OUT); const timedOut = late.ask(DOC, 2);
    const off = await desk(join(root, 'off')); writeFileSync(join(off.paths.stateRoot, 'gate-desk'), 'not a folder'); const broken = off.ask(DOC);
    const old = await desk(join(root, 'old')); old.ask(DOC); old.ends(DOC, 0, 31); const oldBoards = await old.board();
    old.ask(DOC, 1); const measuredAgain = old.jobs(DOC).map(j => [j.status, j.attempt]); old.ends(DOC, 0);
    return { first, redWhy: red.back(), twice, tries, noneWhy: none.back(), timedOut, broken, brokenBack: off.back().length, old: [oldBoards, measuredAgain, await old.board()] };
  },
  /** Both lines at the same PR: the hand line takes it back while the system waits for the lock, merges without asking just before, and comes just after. */
  async once(root) {
    const out: unknown[] = [];
    for (const kind of ['takes back', 'does not ask', 'comes after']) {
      const w = await desk(join(root, kind.replace(/ /g, '-'))); w.ask(DOC); w.ends(DOC, 0); await w.board(); let hand: boolean | undefined;
      const r = await serve(w, [], { again: true, lane: 'desk', ...(kind === 'comes after' ? { afterLand: () => { hand = w.hand(DOC); } }
        : { atLock: () => { if (kind === 'does not ask' || w.ask(DOC, 21)) hand = w.hand(DOC); } }) });
      out.push([kind, hand, w.merged().length, r.has('individual.landed', DOC)]);
    }
    return out;
  },
  /** THE-NEWEST-RESULT-COUNTS: of a pregate and a desk check, both of this very head, the later one is used, and neither speaks for another head. */
  async newest(root) {
    const out: Record<string, unknown> = {};
    const now = async (name: string, pregate: 'GREEN' | 'RED' | null, pregateAge: number, rc: 0 | 1, deskAge: number, moved = false) => {
      const w = await desk(join(root, name)), head = w.heads.get(DOC)!; w.ask(DOC); w.ends(DOC, rc, deskAge);
      w.deps.receipt = ((_pr: number, h: string) => h !== head || !pregate ? null : { dir: join(w.dir, 'old'), head, host: 'sim', focused: [], rawDir: w.dir, mtimeMs: Date.now() - pregateAge * MIN, ...(pregate === 'RED' ? { red: true } : {}) }) as never;
      if (moved) { w.push(DOC, 'a new head'); w.review(DOC, 'pass'); }
      const said = boardingEnvelope(w.deps, w.paths, await w.deps.prNow(DOC) as never); out[name] = 'why' in said ? said.why!.replace(/@.*/, '').trim() : said.receipt.startsWith('desk-') ? 'desk' : 'pregate';
    };
    await now('old-red-new-green', 'RED', 20, 0, 2); await now('old-green-new-red', 'GREEN', 20, 1, 2); await now('old-desk-red-new-green', 'GREEN', 2, 1, 20); await now('old-desk-green-new-red', 'RED', 2, 0, 20);
    await now('other-head', null, 0, 0, 2, true);
    return out;
  },
  /** PASSED-OVER-GOES-TO-THE-DESK: main took over a pregate GREEN. The desk measures the head once, and it boards on that. The pregate is asked for when the desk
   *  is full, when its result is RED, when two checks ended without one, when a pregate of it runs already, and for a PR of a person. */
  async passedOver(root) {
    const out: Record<string, unknown> = {};
    for (const kind of ['desk', 'full', 'red', 'no result', 'pregate runs', 'person']) {
      const w = await desk(join(root, kind.replace(' ', '-')), false, { [OLD]: kind === 'person' ? 'src/land-graph/one.ts' : 'docs/notes/old.md' }), base = w.main(), head = w.heads.get(OLD)!, asked: string[] = []; w.clash(OLD, false, `${kind === 'person' ? '// ' : ''}PR ${OLD}\n`);
      w.deps.receipt = ((n: number, h: string) => n === OLD && h === head ? { dir: join(w.dir, 'has'), head, base, host: 'sim', focused: [], rawDir: w.dir } : null) as never;
      const job = (status: string) => ({ key: 'pregate-light-sim', pr: OLD, head, status, rc: null }), rehome = { perTickMax: 5, stranded: () => ({ stranded: false }),
        open: () => kind === 'pregate runs' ? job('running') : null, submit: () => { asked.push('pregate'); return { action: 'requested', key: 'pregate-light-sim' }; } };
      const look = async () => { const { cars, skipped } = await resolveCars([OLD], w.paths, w.deps, undefined, () => null, { ledger: () => {}, rehome: rehome as never }); return cars.length ? `boards on ${cars[0]!.receipt.split('-')[0]}` : `${skipped[0]!.wait} ${skipped[0]!.regate?.jobKey.replace(/-[0-9a-f]{16}$/, '')}`; };
      if (kind === 'full') { w.ask(DOC); const one = w.jobs(DOC)[0]!; for (let i = 1; i <= 20; i++) w.store().write({ ...one, key: `cheap-check-sim${i}`, params: { ...one.params, pr: String(60_000 + i) } }); }
      const first = [await look(), await look()], checks = w.jobs(OLD).length; if (kind === 'no result') { w.dies(OLD); first.push(await look()); w.dies(OLD); } else if (checks) w.ends(OLD, kind === 'red' ? 1 : 0);
      out[kind] = [first, checks, await look(), asked.length];
    }
    return out;
  },
  /** A PR that landed is asked about once more by a list nobody cleaned: no check, and it is not «handed back». */
  async landedAsked(root) { const w = await desk(root); spawnSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-q', '--allow-empty', '-m', `One line (#${DOC})`], { cwd: w.paths.repo }); spawnSync('git', ['update-ref', 'refs/remotes/origin/main', 'HEAD'], { cwd: w.paths.repo }); return [w.ask(DOC), w.ask(DOC, 41), w.jobs(DOC).length, w.back().length]; },
  /** The commit of another PR names this open one in its body. */
  async namedInABody(root) { const w = await desk(root); spawnSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'Another line (#59999)', '-m', `It follows (#${DOC})`], { cwd: w.paths.repo }); spawnSync('git', ['update-ref', 'refs/remotes/origin/main', 'HEAD'], { cwd: w.paths.repo }); return [w.ask(DOC), w.jobs(DOC).length]; },
  /** The minutes count from the intake, once: a PR taken in after 17 has 20 more. One with a GREEN the system never takes in goes back after 40. */
  async fromIntake(root) {
    const w = await desk(root), enter = (min: number, head = w.heads.get(DOC)!) => appendFileSync(w.paths.ledgerFile, JSON.stringify({ at: new Date(w.t + min * MIN).toISOString(), event: 'train.green-intake', pr: DOC, head: head.slice(0, 12), receipt: 'sim' }) + '\n');
    w.ask(DOC); w.ends(DOC, 0); enter(-5); enter(9, 'f'.repeat(40)); enter(17); enter(25);
    const leaves = (min: number) => { appendFileSync(w.paths.ledgerFile, JSON.stringify({ at: new Date(w.t + min * MIN).toISOString(), event: 'train.take', prs: [1] }) + '\n'); };
    leaves(26); const said = [21, 36].map(min => w.ask(DOC, min)), end = w.ask(DOC, 37); w.ask(TEST); w.ends(TEST, 0); return { said, end, neverIn: [w.ask(TEST, 39), w.ask(TEST, 40)], waited: w.back().map(l => Number(l.split(' ')[1]) / MIN) };
  },
};
const BACK = 'person: the system may not land handed-back';
const WANT: Record<string, unknown> = {
  shortHead: ['', 1],
  askFew: [[[BACK, 0], [BACK, 0], ['', 0]], [TEST, OLD].map(pr => `${pr} 0 the desk has no room for its check (20 wait), and it has no receipt`), '', 1],
  leavesSlow: [['queued', 'slow'], ['queued', 'slow'], ['queued', 'slow']],
  boardsMeasured: ['front 1', [[String(DOC), String(TEST)], `${DOC},${TEST}`, '', 1], [[String(DOC)], String(DOC), String(TEST), 0], [[String(DOC)], String(DOC), String(TEST), 0]],
  lands: { asked: ['', '', ''], checks: 1, before: [], boarded: [DOC], after: '', merged: String(DOC), checksAtTheEnd: 1 },
  handsBack: { first: BACK, redWhy: [`${DOC} ${2 * MIN} the desk's check is RED: src/a.test.ts > adds`], twice: BACK, tries: [[1], [2]], noneWhy: [`${DOC} ${4 * MIN} the desk had no result 2 times`], timedOut: BACK, broken: BACK, brokenBack: 1, old: [[], [['queued', 2]], [DOC]] },
  once: [['takes back', true, 1, false], ['does not ask', true, 1, false], ['comes after', false, 1, true]],
  newest: { 'old-red-new-green': 'desk', 'old-green-new-red': 'the desk\'s newest check of this head is RED', 'old-desk-red-new-green': 'pregate', 'old-desk-green-new-red': 'no same-head GREEN receipt', 'other-head': 'no same-head GREEN receipt' },
  passedOver: { desk: [['receipt-regate cheap-check', 'receipt-regate cheap-check'], 1, 'boards on desk', 0], full: [['receipt-regate pregate-light-sim', 'receipt-regate pregate-light-sim'], 0, 'receipt-regate pregate-light-sim', 3], red: [['receipt-regate cheap-check', 'receipt-regate cheap-check'], 1, 'receipt-regate pregate-light-sim', 1],
    'no result': [['receipt-regate cheap-check', 'receipt-regate cheap-check', 'receipt-regate cheap-check'], 1, 'receipt-regate pregate-light-sim', 1],
    'pregate runs': [['receipt-regate pregate-light-sim', 'receipt-regate pregate-light-sim'], 0, 'receipt-regate pregate-light-sim', 0], person: [['receipt-regate pregate-light-sim', 'receipt-regate pregate-light-sim'], 0, 'receipt-regate pregate-light-sim', 3] },
  landedAsked: ['it has landed', 'it has landed', 0, 0], namedInABody: ['', 1],
  fromIntake: { said: ['', ''], end: BACK, neverIn: ['', BACK], waited: [37, 40] },
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'SYSTEM-MEASURES-ITS-SHARE', title: 'A new PR of the system\'s share is measured once by the desk, boards on that GREEN and is merged once', async run(ctx) {
  const got: Record<string, unknown> = {};
  for (const [name, run] of Object.entries(CASES)) got[name] = await run(join(ctx.universeRoot, name));
  ctx.recorder.event('land.system-measures', got);
  return JSON.stringify(got) === JSON.stringify(WANT) ? { ok: true } : { ok: false, reason: 'the share is not measured and landed as said', diff: JSON.stringify({ got, want: WANT }) };
} }];
