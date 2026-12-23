// DECIDE-LOOKS-AT-EVERY-PR — 12-23 13:27 KST: one landing tick looked at 47 PRs and put off 630 with «decide budget 180 s spent», most of them tick after tick.
// 216 of 223 unread PRs had no receipt at all; each still had all its reviews read, about a second each, for an answer that is «no receipt» whatever they say.
// Real: tickLand with its budget, order, cache and ledger, and decide(). Given: the PR list, what a read costs on the clock, and which PRs have a receipt.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decide, tickLand, type Facts, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import type { IncrementalDecideDeps } from '../../../land-graph/incremental-decide.js';
import type { ReviewAdmission } from '../../../land-graph/review-hold.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sha = (n: number): string => `c${String(n).padStart(39, '0')}`;
const FIRST = 82_000;
const prOf = (i: number, title = `feat: #${i}`): PrInfo => ({ number: FIRST + i, head: sha(i), base: 'main', draft: false, state: 'OPEN', title, author: 'HAND-1', files: [`src/mod-${i}/index.ts`], headRef: `hand/pr-${i}` });
const wait: ReviewAdmission = { admit: false, cls: 'review-required', why: 'sim: waits for its review' };
const held: ReviewAdmission = { admit: false, cls: 'held', why: 'held (title [hold])' };

/** Land ticks over `total` PRs of which the last `ready` have a GREEN receipt. A receipt costs `receipt` seconds, a full review read one second. */
function world(stateRoot: string, o: { total: number; ready: number; receipt?: number; /** as before: every PR has its reviews read */ asBefore?: boolean; fault?: boolean }) {
  let clock = 0, now = Date.parse('2026-12-23T04:27:00Z');
  const prs = Array.from({ length: o.total }, (_, i) => prOf(i, i === 3 ? '[hold] feat: #3' : undefined));
  const isReady = (n: number) => n - FIRST >= o.total - o.ready, asked: number[] = [], opened: number[] = [];
  const incremental: IncrementalDecideDeps = { mainSha: () => 'm'.repeat(40), mainChangedFiles: () => new Set(),
    receiptFingerprint: (n, h) => `verified-receipts|${isReady(n) ? `g:${n}-${h.slice(0, 12)}-sim:1` : ''}||rev:0|` };
  const deps = (): LandDeps => ({ stateRoot, now: () => new Date(now), mode: 'live', slots: 2, listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
    receipt: n => { opened.push(n); clock += (isReady(n) ? o.receipt ?? 1 : 0.02) * 1000; return isReady(n) ? { head: sha(n - FIRST), dir: `/sim/${n}`, host: 'sim', at: '', focused: [], red: { failed: [{ name: 'tests', exit: 1 }] } } as unknown as Receipt : null; },
    reviewHold: p => { asked.push(p.number); clock += 1000; return p.title.startsWith('[hold]') ? held : wait; },
    ...(o.asBefore ? {} : { heldBeforeReceipt: (p: PrInfo) => { if (o.fault) throw Error('sim: the policy cannot be read'); return p.title.startsWith('[hold]') ? held : wait; } }),
    reviewHoldFp: () => 'rh:[null,true,[],[]]', olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [], land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
    incremental, clock: () => clock, decideBudgetSec: 180 });
  const rows = () => readFileSync(join(stateRoot, 'land-graph', 'ledger.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { pr: number; event: string; why?: string; cls?: string });
  return { rows, async tick() {
    clock = 0; asked.length = 0; opened.length = 0; const before = (() => { try { return rows().length; } catch { return 0; } })();
    const r = await tickLand(deps()); now += 10 * 60_000; // not-policy: the next tick
    const wrote = rows().slice(before), unseen = wrote.filter(x => x.event === 'not-seen').map(x => x.pr);
    return { sec: Math.round(clock / 1000), unseen, twice: r.budget?.notSeenTwice ?? [], asked: [...asked], opened: [...opened], refusedAsBudget: wrote.filter(x => x.event === 'decision' && /^decide budget /u.test(x.why ?? '')).length,
      cls: (i: number) => r.decisions.find(d => d.pr === FIRST + i)?.cls ?? null, putOff: r.decisions.filter(d => d.why.startsWith('decide budget ')).length };
  } };
}

const CASES: Record<string, { title: string; run(root: string): Promise<unknown> }> = {
  'IN-ONE-TICK': { title: '640 open PRs, 40 with a receipt: one tick looks at all of them in its 180 s, and reads the reviews of 40', run: async root => {
    const now = await world(root, { total: 640, ready: 40 }).tick(), old = await world(join(root, 'old'), { total: 640, ready: 40, asBefore: true }).tick();
    return (now.putOff === 0 && now.sec <= 180 && now.asked.length === 40 && old.putOff > 400 && old.unseen.length === old.putOff) || { now, old: { putOff: old.putOff, sec: old.sec } }; } },
  'NEXT-TICK-FIRST': { title: 'Too many receipts for one tick: PRs without one are still looked at, the rest is «not seen», no decision, and is first next tick', run: async root => {
    const w = world(root, { total: 400, ready: 150, receipt: 2 }), one = await w.tick(), two = await w.tick(), three = await w.tick(), last = await w.tick();
    const ready = (n: number) => n - FIRST >= 250;
    return (one.unseen.length > 60 && one.unseen.every(ready) && one.refusedAsBudget + two.refusedAsBudget === 0 && one.twice.length === 0
      && two.opened.slice(0, 5).every(n => one.unseen.includes(n)) && !two.opened.some(n => one.opened.includes(n)) // what the first tick read is kept
      && two.twice.length === one.unseen.length - two.opened.length && three.twice.length === 0 && last.opened.length === 0) || { one: { ...one, asked: 0, opened: one.opened.length }, two: { ...two, asked: 0 }, three, last }; } },
  'SAME-ANSWER': { title: 'Without a receipt the mark alone gives the answer all reviews would give, for every kind of review', run: async () => {
    const all: (ReviewAdmission | null)[] = [null, held, wait, { admit: false, cls: 'review-fail', why: 'FAIL', openCore: true } as ReviewAdmission, { admit: true, why: 'clear' } as unknown as ReviewAdmission];
    const answer = (reviewHold: ReviewAdmission | null, older: string | null) => JSON.stringify(decide({ pr: prOf(1), receipt: null, olderReceiptHead: older, focused: null, hold: null, security: [], landedBefore: false, reviewHold } as Facts));
    const wrong = all.flatMap(a => [null, sha(9)].filter(older => answer(a, older) !== answer(a && !a.admit && a.cls === 'held' ? held : wait, older)).map(older => [a && !a.admit ? a.cls : a?.via, older]));
    return wrong.length === 0 || wrong; } },
  'MARK-STILL-HOLDS': { title: 'A PR with a hold mark and no receipt is held; when the mark cannot be read, all of its reviews are asked as before', run: async root => {
    const good = await world(root, { total: 20, ready: 0 }).tick(), bad = await world(join(root, 'bad'), { total: 20, ready: 0, fault: true }).tick();
    return (good.cls(3) === 'held' && good.cls(4) === 'no-receipt' && good.asked.length === 0 && bad.cls(3) === 'held' && bad.cls(4) === 'no-receipt' && bad.asked.length === 20) || { good, bad }; } },
};
export const CASE_NAMES = Object.keys(CASES);
export const redOf = async (name: string, root: string): Promise<string | null> => { const r = await CASES[name]!.run(root); return r === true ? null : JSON.stringify(r); };
export const simWorldScenarios: readonly SimWorldScenario[] = CASE_NAMES.map(name => ({ id: `DECIDE-LOOKS-AT-EVERY-PR-${name}`, title: CASES[name]!.title,
  async run(ctx) { const red = await redOf(name, ctx.universeRoot); ctx.recorder.event('decide-looks', { ok: !red }); return red ? simWorldFailure('the decide tick differs', red) : { ok: true }; } }));
