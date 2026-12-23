// LAND-DECIDE-STARTS-LATE — 12-23 11:04 KST: a decide tick took 1,353 s and decided 2 PRs; 605 were put off with «decide budget 180 s spent».
// Putting them in order and settling the desk had used 172 of the 180 s before the first PR, and every review row (one every 2 s) made the 10 MB ledger be
// parsed again. Real: tickLand with its budget and cache, createReviewIndex on a ledger file. Given: the PR list, the clock, the rows.
import { appendFileSync, mkdirSync, renameSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import type { IncrementalDecideDeps } from '../../../land-graph/incremental-decide.js';
import { createReviewIndex } from '../../../land-graph/review-hold.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sha = (n: number): string => `b${String(n).padStart(39, '0')}`;
/** One tick over 100 PRs: `prep` seconds pass while the list is put in order, and each PR takes `read` seconds. */
async function tick(stateRoot: string, prep: number, read: number) {
  let clock = 0;
  const prs = Array.from({ length: 100 }, (_, i): PrInfo => ({ number: 81000 + i, head: sha(i), base: 'main', draft: false, state: 'OPEN', title: `feat: #${i}`, author: 'HAND-1', files: [`src/mod-${i}/index.ts`], headRef: `hand/pr-${i}` }));
  const incremental: IncrementalDecideDeps = { mainSha: () => 'm'.repeat(40), mainChangedFiles: () => new Set(prs.flatMap(p => p.files)), receiptFingerprint: (n, h) => `none:${n}:${h.slice(0, 12)}` };
  const deps: LandDeps = { stateRoot, now: () => new Date('2026-12-23T02:04:00Z'), mode: 'live', slots: 2, listPrs: async () => prs, order: rows => { clock += prep * 1000; return [...rows]; }, prNow: async n => prs.find(p => p.number === n) ?? null,
    receipt: () => { clock += read * 1000; return null; }, olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [], land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
    reviewHoldFp: () => 'rh:[null,true,[],[]]', incremental, clock: () => clock, decideBudgetSec: 180 };
  const r = await tickLand(deps), putOff = r.decisions.filter(d => (d.why ?? '').startsWith('decide budget 180 s spent')).length;
  return { decided: r.decisions.length - putOff, putOff, sec: clock / 1000 };
}

/** What an index that saw the ledger grow says must be what a fresh one says, and it judges each new row once. */
function growing(root: string) {
  mkdirSync(join(root, 'stage-ledger'), { recursive: true }); mkdirSync(join(root, 'review-results'), { recursive: true });
  const file = join(root, 'stage-ledger', 'review.jsonl'), wrong: string[] = [];
  let judged = 0;
  const grown = createReviewIndex(root, () => { judged++; return true; });
  const prs = [1, 2, 3], row = (id: string, pr: number, verdict: string, n: number) => `${JSON.stringify({ phase: 'result', id, at: `2026-12-23T02:00:${String(n).padStart(2, '0')}Z`, meta: { reviewed: true, verdict, pr, head: sha(pr), model: 'sim', reviewer: 'sim', must: verdict === 'fail' ? ['the 값 is wrong'] : [], securityFindings: [] } })}\n`;
  const same = (step: string, want?: number) => {
    const before = judged, got = JSON.stringify(prs.map(grown)), cost = judged - before, fresh = JSON.stringify(prs.map(createReviewIndex(root, () => true)));
    if (got !== fresh) wrong.push(`${step}: ${got.slice(0, 200)} ≠ ${fresh.slice(0, 200)}`);
    if (want !== undefined && cost !== want) wrong.push(`${step}: judged ${cost} rows, not ${want}`);
  };
  writeFileSync(file, Array.from({ length: 30 }, (_, i) => row(`r${i}`, 1 + i % 3, i % 2 ? 'pass' : 'fail', i)).join(''));
  same('first read', 30); same('nothing new', 0);
  appendFileSync(file, row('r31', 1, 'pass', 31)); same('one row more', 1);
  appendFileSync(file, row('r0', 1, 'warn', 32)); same('the same review written again', 1);
  const half = Buffer.from(row('r33', 2, 'fail', 33)), cut = half.indexOf(Buffer.from('값')) + 1;   // a reader comes while the row is half on disk, inside one character
  appendFileSync(file, half.subarray(0, cut)); same('half a row', 0);
  appendFileSync(file, half.subarray(cut)); same('the rest of it', 1);
  appendFileSync(file, row('r34', 3, 'pass', 34).trimEnd()); same('a row whose newline is not there yet', 0);
  appendFileSync(file, '\n'); same('its newline', 1);
  appendFileSync(file, row('r35', 3, 'fail', 35)); same('the row behind it', 1);
  truncateSync(file, Buffer.byteLength(row('r0', 1, 'fail', 0))); same('a cut ledger', 1);
  writeFileSync(`${file}.new`, Array.from({ length: 40 }, (_, i) => row(`n${i}`, 1 + i % 2, 'pass', i)).join('')); renameSync(`${file}.new`, file); same('another file in its place', 40);
  writeFileSync(file, Array.from({ length: 50 }, (_, i) => row(`m${i}`, 3, 'fail', i)).join('')); same('the same file written over, longer', 50);
  return wrong;
}

/** The rules may change while the ledger stands still: which verdicts are a FAIL, and whose review counts. */
function rules(root: string) {
  mkdirSync(join(root, 'stage-ledger'), { recursive: true }); mkdirSync(join(root, 'review-results'), { recursive: true });
  writeFileSync(join(root, 'stage-ledger', 'review.jsonl'), ['old', 'new'].map((model, i) => `${JSON.stringify({ phase: 'result', id: model, at: `2026-12-23T02:00:0${i}Z`, meta: { reviewed: true, verdict: 'bad', pr: 1, head: sha(i), model, reviewer: model, securityFindings: [] } })}\n`).join(''));
  let clock = 0, fails = ['fail'], refused = '';
  const accept: Parameters<typeof createReviewIndex>[1] = r => r.model !== refused, index = () => createReviewIndex(root, accept, () => null, () => fails, () => clock), kept = index(), wrong: string[] = [];
  const same = (step: string) => { const got = JSON.stringify(kept(1)), fresh = JSON.stringify(index()(1)); if (got !== fresh) wrong.push(`${step}: ${got} ≠ ${fresh}`); return got; };
  const first = same('first read');
  fails = ['fail', 'bad']; if (same('another verdict is a FAIL') === first) wrong.push('the verdict rule changed nothing');
  refused = 'old'; clock = 600_000; if (same('a reviewer no longer counts, ten minutes on').includes('"old"')) wrong.push('the refused reviewer is still there');
  return wrong;
}

const CASES: Record<string, { title: string; run(root: string): Promise<string | null> }> = {
  'LONG-PREPARATION': { title: 'A tick that prepares for 340 s still decides PRs for its 180 s', run: async root => {
    const r = await tick(root, 340, 10), short = await tick(join(root, 'short'), 0, 10); return r.decided >= 18 && r.decided === short.decided ? null : JSON.stringify({ r, short }); } },
  'BUDGET-STILL-ENDS-IT': { title: 'Past 180 s of deciding the rest is put off to the next tick, as before', run: async root => {
    const r = await tick(root, 340, 60); return r.decided >= 3 && r.decided <= 4 && r.putOff === 100 - r.decided ? null : JSON.stringify(r); } },
  'LEDGER-GROWS': { title: 'A review ledger that grows, is cut or is replaced while it is read loses no row, counts none twice, and only new rows are read', run: async root => growing(root).join(' | ') || null },
  'RULES-CHANGE': { title: 'The ledger stands still and the review rules change: the kept answer follows them', run: async root => rules(root).join(' | ') || null },
};
export const CASE_NAMES = Object.keys(CASES);
export const redOf = (name: string, root: string): Promise<string | null> => CASES[name]!.run(root);
export const simWorldScenarios: SimWorldScenario[] = Object.entries(CASES).map(([name, c]) => ({ id: `LAND-DECIDE-STARTS-LATE-${name}`, title: c.title,
  run: async ctx => { const red = await c.run(ctx.universeRoot); return red ? simWorldFailure('the decide tick differs', red) : { ok: true }; } }));
