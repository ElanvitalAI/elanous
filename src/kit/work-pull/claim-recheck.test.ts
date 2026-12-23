import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { addItem, listChecklist } from '../../release-loop/checklist.js';
import { debug } from '../../debug/log.js';
import type { PrView } from '../../steward/space/model.js';
import { liveGhGovernorPolicy } from '../gh-governor/index.js';
import { heldBoards } from '../hq-query-gate/read-model.js';
import { workNextAcrossBoards } from './board-walk.js';
import { liveWorkNextBoards, liveWorkNextContext, type WorkNextContext } from './board-walk-live.js';

const V = '9.9.9';
let root = '';
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'claim-recheck-')); setElanousConfigDir(root);
  addItem(V, { id: 'TAKEN-MEANWHILE', title: 'first in line', priority: 'P0', doneCriterion: 'tests pass' });
  addItem(V, { id: 'STILL-FREE', title: 'second', priority: 'P1', doneCriterion: 'tests pass' });
});
afterEach(() => { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); });

const pr = (number: number, title: string, branch: string): PrView =>
  ({ number, head: String(number).padEnd(40, 'a'), branch, title, body: '', draft: true, updatedAt: new Date().toISOString() });
const raw = (p: PrView) => ({ number: p.number, headRefOid: p.head, headRefName: p.branch, title: p.title, body: p.body, isDraft: p.draft, updatedAt: p.updatedAt, files: [] });
const known = pr(100, 'unrelated', 'OP/unrelated');
/** An open-PR copy of `mode` that lists only #100, and what GitHub would answer now. */
function world(mode: 'fresh' | 'stale-served', newest: (limit: number) => readonly PrView[]) {
  let asked = 0;
  const ctx = liveWorkNextContext(Date.now(), {
    readWorkPullPrs: () => ({ prs: [raw(known)], state: { mode, ageSec: mode === 'fresh' ? 10 : 600 } }),
    newestPrs: (limit) => { asked++; return newest(limit); },
    receipts: () => [], verdicts: () => [], lanes: () => undefined, active: () => new Map(),
  });
  return { ctx, asked: () => asked };
}
/** The live boards without the overlap gate (it reads GitHub on its own and is not the subject here). */
const boards = (seat: string, ctx: WorkNextContext) => {
  const live = liveWorkNextBoards(seat, { version: V, ctx });
  return { ...live, depsFor: (v: string) => ({ ...live.depsFor(v), overlapAtClaim: undefined }) };
};
const pull = (seat: string, ctx: WorkNextContext, opts: { peek?: boolean } = {}) => workNextAcrossBoards(seat, boards(seat, ctx), opts);
const owner = (id: string) => listChecklist(V).items.find((i) => i.id === id)?.owner;

test('a PR opened after the copy, by a seat that holds no claim: its cell is not given out, the next one is', () => {
  const w = world('stale-served', () => [pr(101, '[TC] TAKEN-MEANWHILE', 'TC/taken-meanwhile'), known]);
  expect(pull('HAND-11', w.ctx)).toMatchObject({ code: 0, cell: { id: 'STILL-FREE' } });
  expect(owner('TAKEN-MEANWHILE')).toBeUndefined();
  expect(w.asked()).toBe(1);
});

test('nothing new was opened: the first cell is given out after one read', () => {
  const w = world('stale-served', () => [known]);
  expect(pull('HAND-11', w.ctx)).toMatchObject({ code: 0, cell: { id: 'TAKEN-MEANWHILE' } });
  expect(w.asked()).toBe(1);
});

test('no extra read for a fresh copy, for a look, or on the gate thread', () => {
  const fresh = world('fresh', () => []);
  const old = world('stale-served', () => []);
  pull('HAND-12', old.ctx, { peek: true });
  workNextAcrossBoards('HAND-12', heldBoards(boards('HAND-12', old.ctx), []));
  expect(old.asked()).toBe(0);
  pull('HAND-11', fresh.ctx);
  expect(fresh.asked()).toBe(0);
});

test('exactly the limit of new PRs, and one more: a cell the read page names is not given out either way', () => {
  const limit = liveGhGovernorPolicy()!.snapshot.claimRecheckLimit;
  for (const [seat, opened] of [['HAND-11', limit], ['HAND-12', limit + 1]] as const) {
    addItem(V, { id: `FREE-${opened}`, title: 'free', priority: 'P1', doneCriterion: 'tests pass' });
    // GitHub's newest `opened` PRs all came after the copy; the oldest one a page of `limit` still holds names the first cell.
    const news = Array.from({ length: opened }, (_, i) => pr(200 + opened - i, 'other', 'OP/other'));
    news[limit - 1] = pr(news[limit - 1]!.number, '[TC] TAKEN-MEANWHILE', 'TC/taken-meanwhile');
    let read = 0;
    const w = world('stale-served', (n) => { read = n; return [...news, known].slice(0, n); });
    const taken = pull(seat, w.ctx);
    expect(taken.code).toBe(0);
    expect(taken.code === 0 && taken.cell.id).not.toBe('TAKEN-MEANWHILE');
    expect(read).toBe(limit + 1);
  }
  expect(owner('TAKEN-MEANWHILE')).toBeUndefined();
});

test('the page says whether it reached the copy: silent at the limit, logged one past it', () => {
  const limit = liveGhGovernorPolicy()!.snapshot.claimRecheckLimit;
  const log = spyOn(debug, 'log');
  const short = () => log.mock.calls.filter((c) => c[1] === 'claim-recheck-short' || c[1] === 'claim-recheck-unread').map((c) => c[1]);
  try {
    const opened = (n: number) => world('stale-served', (ask) => [...Array.from({ length: n }, (_, i) => pr(200 + n - i, 'other', 'OP/other')), known].slice(0, ask));
    expect(pull('HAND-11', opened(limit).ctx).code).toBe(0);
    expect(short()).toEqual([]);
    expect(pull('HAND-12', opened(limit + 1).ctx).code).toBe(0);
    expect(short()).toEqual(['claim-recheck-short']);
  } finally { log.mockRestore(); }
});

test('GitHub does not answer: the hand still works', () => {
  const down = world('stale-served', () => { throw new Error('rate limited'); });
  expect(pull('HAND-11', down.ctx).code).toBe(0);
});
