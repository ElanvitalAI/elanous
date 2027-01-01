// SIM · LAND-REHOME-NO-REGATE-GREEN (OP 12-15 03:3x KST · pregate 줄 22 · 진행 12 중 8 이 land-graph-rehome supply).
//   ANSWERED  a supply re-gate asked at 02:17 «no same-head receipt» for #46485 launched at 03:18 on msb1 although a GREEN for that
//             head had landed at 02:55 by another path — now the desk closes it done («answered») and the slot goes to the next job.
//   RE-ASK    a receipt older than the ask (an explicit re-ask of a head that had one) still runs · the security re-gate always runs ·
//             a receipt without its focused raw here (a stranded twin) still runs.
//   SHARE     8 old supply asks ahead of 4 author asks in one FIFO, room 8 → the supply takes at most its share (half) while authors
//             wait · alone in the queue it takes every slot (work-conserving).
//   EXPIRE    a pregate queued past job-kinds.yaml queued_max_min (12-15: #46070 waited 1468 min) is expired by the desk · a younger
//             one and a phase-held one stay.
//   FRESH     the land receipt supply asks only for a head that moved within pr-aging.yaml supply.fresh_head_max_days.
// The shipped job kinds (graphs/policies/job-kinds.yaml) over the product desk (kit/gate-desk dispatchOnce · answeredBySameHead).
// Only the outside is faked: the clock, the guardian's room, the runner launch, the receipt finder.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { answeredBySameHead, cancel, dispatchOnce, fileDeskStore, finish, parseJobKinds, submit, type DeskStore, type SameHeadReceipt } from '../../../kit/gate-desk/index.js';
import { headAtOf, isFreshPr, parsePrAgingPolicy } from '../../../kit/pr-aging/index.js';
import { rehomeDesk } from '../../../land-graph/land-desk.js';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { strandedReceipts } from '../../../land-graph/receipt-rehome.js';

const repo = resolve(import.meta.dir, '../../../..');
const kinds = parseJobKinds(readFileSync(join(repo, 'graphs/policies/job-kinds.yaml'), 'utf8'));
/** The share scenes read who gets a slot when 8 are free, so one pass may fill all 8 (job-kinds.yaml admission.new_per_tick has its own scenes). */
const wide = { ...kinds, desk: { ...kinds.desk, admission: { ...kinds.desk.admission!, newPerTick: 8 } } }; // 출처: R-TST36 · room 8
const MIN = 60_000; // 출처: R-TST36 · one minute in ms (scenario clock unit)
const ASKED = Date.parse('2026-12-14T17:17:01.522Z'); // 출처: R-TST36 · pregate-light-72caf0a848052c71 submittedAt (#46485 supply ask)
const GREEN_AT = Date.parse('2026-12-14T17:55:48Z'); // 출처: R-TST36 · PREGATE-GREEN/46485-0f8607a0155c-msb1 receipt.json mtime (02:55 KST)
const NOW = Date.parse('2026-12-14T18:18:41.479Z'); // 출처: R-TST36 · the supply job's startedAt (03:18 KST)
const tokens = kinds.kinds.get('pregate-light')!.reaskTokens!; // PREGATE-REREQUEST-INTENT-TOKEN: the reason params of a re-ask (job-kinds.yaml reask_tokens)
const HEAD = '0f8607a0155cc342b0bdb7aecb32add128aeacc6'; // 출처: #46485 head 12-15
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const newStore = (): DeskStore => { const d = mkdtempSync(join(tmpdir(), 'rehome-no-regate-')); dirs.push(d); return fileDeskStore(d, () => NOW); };
const head = (n: number) => n.toString(16).padStart(40, 'a');
// DESK-PASS-UNCHANGED-JOB-REREAD (08fc72c): a pass starts at most admission.newPerTick jobs on ONE host — the room is spread over hosts of that size.
const perHost = kinds.desk.admission?.newPerTick ?? Infinity;
const room = (free: number) => (lane: string) => (lane === 'pregate'
  ? Array.from({ length: Math.ceil(free / perHost) }, (_, i) => ({ host: `msb${i + 1}`, free: Math.min(perHost, free - i * perHost) }))
  : []);
const deps = (store: DeskStore, free: number, answered?: Parameters<typeof dispatchOnce>[2]['answered']) => ({ nowMs: NOW, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 4242, room: room(free), prHeads: () => ({ fetchedAtMs: NOW, heads: new Map(store.list().map(j => [Number(j.params.pr), j.params.head])), files: new Map(store.list().map(j => [Number(j.params.pr), [{ path: 'README.md' }]])) }), ...(answered ? { answered } : {}) }); // 출처: R-TST36 · 장면 리터럴 — any runner pid
const greenAfterAsk: SameHeadReceipt = { dir: '/seat-state/RES/evidence/PREGATE-GREEN/46485-0f8607a0155c-msb1', mtimeMs: GREEN_AT, localRaw: true };

test('ANSWERED: #46485 replay — the supply ask is closed done by the GREEN that landed after it · its slot goes to the next job', () => {
  const store = newStore();
  const supply = submit(store, kinds, { kind: 'pregate-light', by: 'land-graph-rehome', params: { pr: '46485', head: HEAD, why: 'receipt supply: no same-head receipt', regate: 'host-gone' } }, ASKED).job;
  const author = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '46501', head: head(1) } }, ASKED + 50 * MIN).job; // 출처: R-TST36 · 장면 리터럴 — a later author ask
  const r = dispatchOnce(store, kinds, deps(store, 1, (j) => answeredBySameHead(j, (pr, h) => (pr === 46485 && h === HEAD ? greenAfterAsk : null))));
  const receiptFile = `${greenAfterAsk.dir}/receipt.json`; // result.receiptPath is a file like every desk receipt (r1)
  expect(r.answered).toEqual([{ key: supply.key, receipt: receiptFile }]);
  expect(store.read(supply.key)).toMatchObject({ status: 'done', result: { rc: 0, receiptPath: receiptFile } });
  expect(r.launched.map((l) => l.key)).toEqual([author.key]); // the one free slot ran the author's ask, not a re-gate
});

test('ANSWERED (any requester): a COS ask for a head whose GREEN landed after it is closed done too — no requester branch', () => {
  const store = newStore();
  const cosAsk = submit(store, kinds, { kind: 'pregate-light', by: 'COS', params: { pr: '46480', head: HEAD } }, ASKED).job; // 출처: R-TST36 · OP 04:3x — pregate-light-ea05c53af58fe539 re-queued by=COS
  const r = dispatchOnce(store, kinds, deps(store, 1, (j) => answeredBySameHead(j, (pr, h) => (pr === 46480 && h === HEAD ? greenAfterAsk : null))));
  expect([r.answered?.map((a) => a.key), r.launched.length]).toEqual([[cosAsk.key], 0]);
});

test('RE-ASK: an older receipt, the security re-gate and a receipt without its raw here all still run', () => {
  const job = { kind: 'pregate-light', params: { pr: '46485', head: HEAD }, submittedAt: new Date(ASKED).toISOString() };
  expect(answeredBySameHead(job, () => ({ ...greenAfterAsk, mtimeMs: ASKED - MIN }))).toBeNull(); // written before the ask = a re-ask
  expect(answeredBySameHead({ ...job, params: { ...job.params, regate: 'security' } }, () => greenAfterAsk)).toBeNull(); // RECEIPT-SOURCE-REGATE
  expect(answeredBySameHead(job, () => ({ ...greenAfterAsk, localRaw: false }))).toBeNull(); // a stranded twin (LAND-RECEIPT-REHOME)
  expect(answeredBySameHead({ ...job, kind: 'pr-facts' }, () => greenAfterAsk)).toBeNull(); // only the receipt-writing kind
  expect(answeredBySameHead(job, () => greenAfterAsk)?.receipt).toBe(`${greenAfterAsk.dir}/receipt.json`);
});

test('RE-ASK (PREGATE-REREQUEST-INTENT-TOKEN · after requeue): a tokenless re-ask is answered by a GREEN written before it · a token re-ask runs over it', () => {
  const store = newStore();
  const first = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '46485', head: HEAD } }, ASKED).job;
  cancel(store, first.key, ASKED + 10 * MIN); // 출처: R-TST36 · 장면 리터럴 — the first ask is cancelled
  const reAskAt = GREEN_AT + 5 * MIN; // 출처: R-TST36 · 장면 리터럴 — the explicit re-ask comes after the GREEN
  const again = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '46485', head: HEAD } }, reAskAt);
  expect([again.requeued, again.job.submittedAt, again.job.queuedAt]).toEqual([true, first.submittedAt, new Date(reAskAt).toISOString()]);
  const find = (pr: number, h: string) => (pr === 46485 && h === HEAD ? greenAfterAsk : null);
  const r = dispatchOnce(store, kinds, deps(store, 1, (j) => answeredBySameHead(j, find, tokens)));
  expect(r.answered).toEqual([{ key: first.key, receipt: `${greenAfterAsk.dir}/receipt.json` }]); // no token = no stated reason for a new run → the GREEN answers whatever its time
  expect(r.launched).toEqual([]);
  // the same re-ask with a reason token is a new run the requester wants — the GREEN before it does not answer it (r1)
  const store2 = newStore();
  const f2 = submit(store2, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '46485', head: HEAD } }, ASKED).job;
  cancel(store2, f2.key, ASKED + 10 * MIN);
  const tok = submit(store2, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '46485', head: HEAD, regate: 'receipt-source' } }, reAskAt);
  expect(dispatchOnce(store2, kinds, deps(store2, 1, (j) => answeredBySameHead(j, find, tokens))).launched.map((l) => l.key)).toEqual([tok.job.key]);
  expect(answeredBySameHead({ ...tok.job, queuedAt: new Date(GREEN_AT - MIN).toISOString() }, find, tokens)?.receipt).toBe(`${greenAfterAsk.dir}/receipt.json`); // a GREEN after the current ask still answers
});

test('RE-ASK (r1 · re-gate without a cancel): a finished job asked again for the same head runs over the GREEN before the ask · answered by one after', () => {
  const store = newStore();
  const first = submit(store, kinds, { kind: 'pregate-light', by: 'land-graph-rehome', params: { pr: '46485', head: HEAD } }, ASKED).job;
  expect(dispatchOnce(store, kinds, deps(store, 1)).launched.map((l) => l.key)).toEqual([first.key]);
  finish(store, first.key, first.attempt, { rc: 0 }, NOW); // the first run passed — its own GREEN
  const ownGreen: SameHeadReceipt = { ...greenAfterAsk, mtimeMs: NOW + MIN }; // 출처: R-TST36 · 장면 리터럴 — written right after the first run
  const reAskAt = NOW + 5 * MIN; // 출처: R-TST36 · 장면 리터럴 — a re-gate of the same head, no cancel
  const again = submit(store, kinds, { kind: 'pregate-light', by: 'land-graph-rehome', params: { pr: '46485', head: HEAD, regate: 'host-gone' } }, reAskAt);
  expect([again.requeued, again.job.submittedAt, again.job.queuedAt]).toEqual([true, first.submittedAt, new Date(reAskAt).toISOString()]);
  const r = dispatchOnce(store, kinds, { ...deps(store, 1, (j) => answeredBySameHead(j, () => ownGreen, tokens)), nowMs: reAskAt + MIN }); // 출처: R-TST36 · 장면 리터럴
  expect([r.answered, r.launched.map((l) => l.key)]).toEqual([undefined, [first.key]]); // the GREEN predates this ask — it runs
  expect(answeredBySameHead(again.job, () => ({ ...ownGreen, mtimeMs: reAskAt + MIN }), tokens)?.receipt).toBe(`${greenAfterAsk.dir}/receipt.json`); // 출처: R-TST36 · 장면 리터럴 — a GREEN after the re-ask answers it
});

test('ANSWERED (r1 · no false launch-zero): every queued ask answered ⊕ launched 0 is not a stalled lane', () => {
  const store = newStore();
  submit(store, kinds, { kind: 'pregate-light', by: 'land-graph-rehome', params: { pr: '46485', head: HEAD, regate: 'host-gone' } }, ASKED);
  const r = dispatchOnce(store, kinds, deps(store, 4, (j) => answeredBySameHead(j, (pr, h) => (pr === 46485 && h === HEAD ? greenAfterAsk : null)))); // 출처: R-TST36 · 장면 리터럴 — room 4, nothing left to launch
  expect([r.answered?.length, r.launched.length, r.stalled]).toEqual([1, 0, undefined]);
  expect(dispatchOnce(store, kinds, deps(store, 4)).stalled).toBeUndefined(); // 출처: R-TST36 · 장면 리터럴 — the next pass: no false launch-zero streak either
});

test('SHARE: 8 old supply asks ahead of 4 author asks · room 8 → the supply takes its share, the authors the rest', () => {
  const store = newStore();
  const share = kinds.kinds.get('pregate-light')!.requesterShareMax!['land-graph-rehome']!;
  for (let i = 0; i < 8; i++) submit(store, kinds, { kind: 'pregate-light', by: 'land-graph-rehome', params: { pr: String(46000 + i), head: head(100 + i), why: 'receipt supply: no same-head receipt · decide budget parked' } }, ASKED + i * MIN); // 출처: R-TST36 · 12-15 03:2x 진행 12 중 rehome 8
  for (let i = 0; i < 4; i++) submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: String(46490 + i), head: head(200 + i) } }, ASKED + 30 * MIN + i * MIN); // 출처: R-TST36 · 장면 리터럴 — later author asks
  const r = dispatchOnce(store, wide, deps(store, 8)); // 출처: R-TST36 · 장면 리터럴 — 8 free pregate slots
  const by = (who: string) => r.launched.filter((l) => store.read(l.key)!.by === who).length;
  expect(by('land-graph-rehome')).toBe(Math.floor(8 * share));
  expect(by('OP')).toBe(4);
  expect(r.yielded?.['pregate-light:land-graph-rehome']).toBe(8 - Math.floor(8 * share));
});

test('SHARE (r1 · work-conserving): supply 8 ⊕ author 1 · room 8 → the author runs and the supply takes the 7 slots left (none idle)', () => {
  const store = newStore();
  for (let i = 0; i < 8; i++) submit(store, kinds, { kind: 'pregate-light', by: 'land-graph-rehome', params: { pr: String(46000 + i), head: head(800 + i) } }, ASKED + i * MIN); // 출처: R-TST36 · 밤 목자 r1 장면 supply 8
  const author = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '46490', head: head(900) } }, ASKED + 30 * MIN).job; // 출처: R-TST36 · r1 장면 author 1
  const r = dispatchOnce(store, wide, deps(store, 8)); // 출처: R-TST36 · r1 장면 room 8
  expect(r.launched.length).toBe(8); // 출처: R-TST36 · room 8 — no slot idles
  expect(r.launched.some((l) => l.key === author.key)).toBe(true);
  expect(r.yielded).toEqual({ 'pregate-light:land-graph-rehome': 1 }); // 출처: R-TST36 · 9 asks − 8 slots = the one supply ask still waiting
});

test('SHARE (work-conserving): the supply alone in the queue takes every slot', () => {
  const store = newStore();
  for (let i = 0; i < 6; i++) submit(store, kinds, { kind: 'pregate-light', by: 'land-graph-rehome', params: { pr: String(46000 + i), head: head(300 + i), why: 'receipt supply: no same-head receipt' } }, ASKED + i * MIN); // 출처: R-TST36 · 장면 리터럴
  const r = dispatchOnce(store, wide, deps(store, 6)); // 출처: R-TST36 · 장면 리터럴 — 6 free slots
  expect([r.launched.length, r.yielded]).toEqual([6, undefined]);
});

test('SHARE (변이 기준): without the YAML share the old FIFO lets the 8 supply asks take all 8 slots', () => {
  const store = newStore();
  const plain = { ...kinds, kinds: new Map([...kinds.kinds].map(([id, k]) => [id, id === 'pregate-light' ? { ...k, requesterShareMax: undefined } : k])) };
  for (let i = 0; i < 8; i++) submit(store, plain, { kind: 'pregate-light', by: 'land-graph-rehome', params: { pr: String(46000 + i), head: head(400 + i) } }, ASKED + i * MIN); // 출처: R-TST36 · as SHARE
  for (let i = 0; i < 4; i++) submit(store, plain, { kind: 'pregate-light', by: 'OP', params: { pr: String(46490 + i), head: head(500 + i) } }, ASKED + 30 * MIN + i * MIN); // 출처: R-TST36 · as SHARE
  const r = dispatchOnce(store, plain, deps(store, 8)); // 출처: R-TST36 · as SHARE
  expect(r.launched.every((l) => store.read(l.key)!.by === 'land-graph-rehome')).toBe(true);
});

test('EXPIRE: a pregate queued past queued_max_min is expired by the desk · a younger one and a phase-held one stay', () => {
  const store = newStore();
  const max = kinds.kinds.get('pregate-light')!.queuedMaxMin!;
  const old = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '46070', head: head(600) } }, NOW - 1468 * MIN).job; // 출처: R-TST36 · 12-15 #46070 대기 1468분 (OP 실측)
  store.write({ ...old, attempt: 2 }); // a second try; a first check that never started stays (FIRST-CHECKS-GET-HALF)
  const never = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '46073', head: head(603) } }, NOW - 1468 * MIN).job; // 출처: R-TST36 · as old
  const young = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '46071', head: head(601) } }, NOW - (max - 10) * MIN).job; // 출처: R-TST36 · 장면 리터럴 — under the bound
  const heldOld = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '46072', head: head(602) } }, NOW - 1468 * MIN).job; // 출처: R-TST36 · as old
  const r = dispatchOnce(store, kinds, { ...deps(store, 0), held: (j) => (j.key === heldOld.key ? 'RECOVERY hold' : null) }); // 출처: R-TST36 · 장면 리터럴 — no room, nothing launches
  expect(r.expired).toEqual([{ key: old.key, ageMin: 1468 }]); // 출처: R-TST36 · as old
  expect(store.read(old.key)).toMatchObject({ status: 'cancelled', cancellation: { by: 'gate-desk' } });
  expect([young, heldOld, never].map((j) => store.read(j.key)!.status)).toEqual(['queued', 'queued', 'queued']);
});

test('FRESH: the supply asks only for a head that moved within pr-aging supply.fresh_head_max_days (unknown age = fresh)', () => {
  const aging = parsePrAgingPolicy(readFileSync(join(repo, 'graphs/policies/pr-aging.yaml'), 'utf8'));
  const DAY = 24 * 60 * MIN; // 출처: R-TST36 · one day in ms
  const days = aging.supply.freshHeadMaxDays;
  expect(isFreshPr({ draft: false, headAt: headAtOf(NOW - (days + 1) * DAY, undefined) }, aging, NOW)).toBe(false); // 출처: R-TST36 · 12-15 RED 영수 다수 = 옛 PR(38766 · 43656 …)
  expect(isFreshPr({ draft: false, headAt: headAtOf(NOW - DAY, undefined) }, aging, NOW)).toBe(true);
  expect(isFreshPr({ draft: false, headAt: null }, aging, NOW)).toBe(true);
});

test('FRESH (land tick): two ready heads with no receipt — the 30-day-old one gets no supply pregate, the fresh one gets one', async () => {
  const aging = parsePrAgingPolicy(readFileSync(join(repo, 'graphs/policies/pr-aging.yaml'), 'utf8'));
  const DAY = 24 * 60 * MIN; // 출처: R-TST36 · one day in ms
  const root = mkdtempSync(join(tmpdir(), 'rehome-fresh-')); dirs.push(root);
  const org = join(root, 'federation.yaml');
  writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
  const store = fileDeskStore(join(root, 'gate-desk'), () => NOW);
  const fresh = head(700); const stale = head(701);
  const pr = (number: number, h: string): PrInfo => ({ number, head: h, base: 'main', draft: false, state: 'OPEN', title: 't', author: 'TC', files: ['src/x.ts'] });
  const prs = [pr(46510, fresh), pr(43656, stale)]; // 출처: R-TST36 · 12-15 RED 영수의 옛 PR 43656 (OP 실측) ⊕ a fresh one
  const rehome = rehomeDesk(store, kinds, 8, () => strandedReceipts({ receipts: [], pregateHosts: ['msb1'], unavailable: () => null }), () => NOW); // 출처: R-TST36 · 장면 리터럴 — per-tick cap 8
  const deps: LandDeps = {
    now: () => new Date(NOW), stateRoot: root, mode: 'live', slots: 2, org: { path: org }, // 출처: R-TST36 · 장면 리터럴 — 2 land slots
    listPrs: async () => prs, prNow: async (n) => prs.find((p) => p.number === n) ?? null,
    receipt: () => null, olderReceiptHead: () => null,
    focused: () => 'unreadable', security: () => [], land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {}, rehome,
    prAging: aging, headTimes: () => new Map([[fresh, NOW - DAY], [stale, NOW - 30 * DAY]]), // 출처: R-TST36 · 장면 리터럴 — 1 day vs 30 days
  };
  await tickLand(deps);
  expect(store.list().map((j) => j.params.pr)).toEqual(['46510']);
});
