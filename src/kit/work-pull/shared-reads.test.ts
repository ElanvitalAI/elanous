import { expect, spyOn, test } from 'bun:test';
import childProcess from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readLatestWorkNextCompletion } from '../../seat/codex-hand-launch.js';
import * as sources from '../../steward/space/sources.js';
import { pullLedgerPath, readPulls } from '../../steward/space/sources.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import * as checklist from '../../release-loop/checklist.js';
import { addItem, listChecklist, setItem, swapOwnerIf } from '../../release-loop/checklist.js';
import type { BoardCell, WorkNextDeps } from '../../steward/space/work-next.js';
import { lookOnlyDeps, peekDeps, workNextAcrossBoards } from './board-walk.js';
import { snapshotTargetOf } from './autopark-live.js';
import { snapshotPath, snapshotSlug } from '../gh-governor/open-pr-snapshot.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { liveWorkNextBoards, liveWorkNextContext, type WorkNextContext } from './board-walk-live.js';
import { mergedPrNumbers } from '../../release-loop/green-triage.js';
import { loadPullPolicy } from './index.js';
import { FALLBACK_HQ_GATE_POLICY } from '../hq-query-gate/index.js';
import { createReadModel } from '../hq-query-gate/read-model.js';

test('the last two hours of pulls are read from the tail of a ledger larger than the read window', () => {
  const root = mkdtempSync(join(tmpdir(), 'pulls-'));
  try {
    const path = pullLedgerPath(root); mkdirSync(join(root, 'steward'), { recursive: true });
    const now = Date.parse('2026-12-22T08:00:00Z');
    const old = JSON.stringify({ at: '2026-12-20T00:00:00Z', seat: 'HAND-01', outcome: 'empty', pad: 'x'.repeat(4000) }) + '\n';
    writeFileSync(path, old.repeat(5000)); // 20 MB
    appendFileSync(path, JSON.stringify({ at: '2026-12-22T07:30:00Z', seat: 'HAND-02', outcome: 'claimed' }) + '\n');
    expect(readPulls(root, now)).toEqual({ 'HAND-02': Date.parse('2026-12-22T07:30:00Z') });
    expect(readLatestWorkNextCompletion(path, 'hand-02', now - 3_600_000)).toMatchObject({ outcome: 'claimed', exitCode: 0 });
    expect(readLatestWorkNextCompletion(path, 'hand-01', now - 3_600_000)).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('one pull reads the receipts once for both the wait facts and the park facts', () => {
  const root = mkdtempSync(join(tmpdir(), 'one-read-'));
  setElanousConfigDir(root); // its own house: the park facts read the open-PR file of this folder
  try {
    let reads = 0;
    const receipts: never[] = [];
    const ctx = liveWorkNextContext(Date.now(), { readOpenPrs: () => [], receipts: () => { reads++; return receipts; }, verdicts: () => [] });
    expect(ctx.waitFacts()?.receipts).toBe(receipts);
    expect(ctx.parkFacts()?.receipts).toBe(receipts); // null here = the park facts failed, and one read would prove nothing
    expect(reads).toBe(1);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('two hands that ranked the same cell from the same shared facts: one gets it, the other does not', () => {
  const root = mkdtempSync(join(tmpdir(), 'one-cell-'));
  setElanousConfigDir(root);
  try {
    addItem('9.9.9', { id: 'ONE-CELL', title: 'one cell', priority: 'P1', doneCriterion: 'tests pass' });
    // Both hands hold the same up-to-60-second-old view: the board as it was before either claimed, and the same waiting facts.
    const old = structuredClone(listChecklist('9.9.9').items) as readonly BoardCell[];
    const deps: WorkNextDeps = {
      now: () => Date.now(), version: '9.9.9', versionReason: 'explicit', cells: () => old, waitOf: () => null,
      scopeOf: () => 'OP', lastActiveMs: () => Date.now(), policy: loadPullPolicy, record: () => {},
      swap: (id, input) => swapOwnerIf('9.9.9', id, input),
    };
    const pull = (seat: string) => workNextAcrossBoards(seat, { versions: ['9.9.9'], depsFor: () => deps });
    const [first, second] = [pull('HAND-11'), pull('HAND-12')];
    expect(first).toMatchObject({ code: 0, cell: { id: 'ONE-CELL' } });
    expect(second.code).not.toBe(0);
    expect(listChecklist('9.9.9').items.find((i) => i.id === 'ONE-CELL')?.owner).toBe('HAND-11');
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('landed PRs are the squash numbers that end a subject, never one a subject quotes', () => {
  expect([...mergedPrNumbers('a\tfix one (#101)\nb\trevert of (#102) by hand (#103)\nc\tmention (#104) only\n')]).toEqual([101, 103]);
});

const V = '9.9.9';
const openPr = (number: number) => ({ number, title: 'open', headRefName: 'x/open', headRefOid: 'a'.repeat(40), isDraft: false, labels: [], updatedAt: new Date().toISOString(), files: [] });
/** The live boards without the overlap gate (it reads GitHub on its own and is not the subject here). */
const boardsOf = (seat: string, ctx: WorkNextContext, versions = [V]) => ({ versions, depsFor: (v: string): WorkNextDeps => ({ ...liveWorkNextBoards(seat, { ctx, version: v }).depsFor(v), overlapAtClaim: undefined }) });
const pull = (seat: string, ctx: WorkNextContext, opts: { peek?: boolean } = {}) => workNextAcrossBoards(seat, boardsOf(seat, ctx), opts);
/** #990001 landed · #990002 is still open: only the first repair cell is obsolete. */
function repairBoard(log: { log: string; shallow: boolean }) {
  const root = mkdtempSync(join(tmpdir(), 'one-merge-read-'));
  setElanousConfigDir(root);
  for (const n of [990001, 990002]) {
    addItem(V, { id: `LAND-REPAIR-${n}`, title: `repair #${n}`, priority: 'P1', doneCriterion: 'tests pass' });
    setItem(V, `LAND-REPAIR-${n}`, { status: 'yellow', ...(n === 990002 ? { owner: 'HAND-99', writer: 'HAND-99' } : {}) }, 'test');
  }
  let logs = 0;
  const ctx = () => liveWorkNextContext(Date.now(), {
    readOpenPrs: () => [openPr(990002)], receipts: () => [], verdicts: () => [], lanes: () => undefined, active: () => new Map([['HAND-99', Date.now()]]),
    mergeLog: () => { logs++; return log; },
  });
  const leases = () => { const f = join(root, 'nexus', 'cell-writer-leases.jsonl'); return existsSync(f) ? readFileSync(f, 'utf8') : ''; };
  return {
    ctx, logs: () => logs,
    status: (n: number) => listChecklist(V).items.find((i) => i.id === `LAND-REPAIR-${n}`)?.status,
    state: () => [JSON.stringify(listChecklist(V)), leases()],
    free: (id: string) => addItem(V, { id, title: 'free work', priority: 'P1', doneCriterion: 'tests pass' }),
    done: () => { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); },
  };
}

const gateOf = (b: ReturnType<typeof repairBoard>) => createReadModel({
  now: () => Date.now(), policy: () => FALLBACK_HQ_GATE_POLICY, makeCtx: () => b.ctx(), stamp: () => JSON.stringify(listChecklist(V)),
  boards: (q, ctx) => boardsOf(q.seat, ctx), walk: workNextAcrossBoards,
  fact: () => {}, recipeLine: () => '', msgList: () => ({ code: 0, stdout: '', stderr: '' }),
});
const LANDED = { log: `${'b'.repeat(40)}\tfix (#990001)\n`, shallow: false };
const ask = (gate: ReturnType<typeof gateOf>, seat: string) => gate.run({ query: 'work-next', seat, json: false });

test('a board with only a landed repair left: a look and the resident gate write nothing, the gate sends the hand to its own pull, one pull closes it', () => {
  const b = repairBoard(LANDED);
  try {
    const gate = gateOf(b), before = b.state();
    expect(pull('HAND-10', b.ctx(), { peek: true }).code).toBe(3);
    expect(ask(gate, 'HAND-10')).toMatchObject({ kind: 'needs-cli', why: expect.stringContaining('LAND-REPAIR-990001') });
    expect(b.state()).toEqual(before);
    expect(pull('HAND-10', b.ctx()).code).toBe(3); // nothing to take, and still the clean-up is done
    expect([b.status(990001), b.status(990002)]).toEqual(['done', 'yellow']);
    expect(ask(gate, 'HAND-10')).toMatchObject({ kind: 'answered', code: 3 }); // nothing left to clean: the gate answers itself again
  } finally { b.done(); }
});

test('a claimable cell: the look and the gate see it, take no lease and write nothing', () => {
  const b = repairBoard(LANDED);
  try {
    b.free('FREE-1');
    const before = b.state();
    expect(pull('HAND-10', b.ctx(), { peek: true }).code).toBe(0);
    expect(ask(gateOf(b), 'HAND-10').kind).toBe('needs-cli');
    expect(b.state()).toEqual(before);
    expect(pull('HAND-10', b.ctx())).toMatchObject({ code: 0, cell: { id: 'FREE-1' } });
    expect(b.status(990001)).toBe('done');
  } finally { b.done(); }
});

/** GitHub as `state` answers it, `ms` late · counts the PR state reads. */
function github(state: () => string | null, ms = 0) {
  const real = sources.ghJson; const asked: string[] = [];
  const spy = spyOn(sources, 'ghJson').mockImplementation(((args: string[], ...rest: unknown[]) => {
    if (args[0] !== 'pr' || args[1] !== 'view') return (real as (...a: unknown[]) => unknown)(args, ...rest);
    asked.push(args[2]!); Bun.sleepSync(ms);
    const answer = state();
    if (!answer) throw new Error('gh down');
    return { state: answer };
  }) as never);
  return { asked, restore: () => spy.mockRestore() };
}

test('a repair whose PR only GitHub can tell about: the look and the gate never ask it, the gate leaves it to the pull', () => {
  const b = repairBoard({ log: `${'b'.repeat(40)}\tother (#990009)\n`, shallow: false }); // #990001 neither landed nor open
  const gh = github(() => 'CLOSED', 1_000);
  try {
    setItem(V, 'LAND-REPAIR-990001', { owner: 'HAND-10' }, 'test'); // the caller's own cell: the pull confirms it before letting go
    const gate = gateOf(b), before = b.state();
    pull('HAND-10', b.ctx(), { peek: true }); // module load is not the walk
    const t0 = performance.now();
    pull('HAND-10', b.ctx(), { peek: true });
    expect(ask(gate, 'HAND-10')).toMatchObject({ kind: 'needs-cli', why: expect.stringContaining('#990001') });
    expect(performance.now() - t0).toBeLessThan(1_000); // one read alone takes 1 s
    expect(gh.asked).toEqual([]);
    expect(b.state()).toEqual(before);
    expect(pull('HAND-10', b.ctx()).code).toBe(3);
    expect(gh.asked).toEqual(['990001', '990001']); // the check, then the confirm before the write
    expect(b.status(990001)).toBe('done');
  } finally { gh.restore(); b.done(); }
});

test('two boards: the hand lets go of its closed repair on the first and takes the cell of the second in one pull', () => {
  const b = repairBoard({ log: `${'b'.repeat(40)}\tother (#990009)\n`, shallow: false });
  const gh = github(() => 'CLOSED');
  try {
    const next = '9.9.10';
    setItem(V, 'LAND-REPAIR-990001', { owner: 'HAND-11' }, 'test');
    addItem(next, { id: 'NEXT-1', title: 'next board', priority: 'P1', doneCriterion: 'tests pass' });
    expect(workNextAcrossBoards('HAND-11', boardsOf('HAND-11', b.ctx(), [V, next]))).toMatchObject({ code: 0, cell: { id: 'NEXT-1' } });
    expect(b.status(990001)).toBe('done');
  } finally { gh.restore(); b.done(); }
});

test('two boards, the caller holds a repair whose PR is remembered closed, every live door in place: the gate asks GitHub nothing and leaves it to the pull', () => {
  const b = repairBoard({ log: `${'b'.repeat(40)}\tother (#990009)\n`, shallow: false });
  const gh = github(() => 'CLOSED', 1_000);
  // What reaches the test host's own `gh` instead of the reader above: the open-PR refresh, the claim check, the overlap map.
  const spawned: string[] = [];
  const real = childProcess.spawnSync;
  const spy = spyOn(childProcess, 'spawnSync').mockImplementation(((cmd: string, args?: readonly string[], opts?: object) => {
    if (cmd !== 'gh') return real(cmd, args as string[], opts as never);
    spawned.push((args ?? []).join(' '));
    return { status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from('gh down'), signal: null, pid: 0, output: [] };
  }) as never);
  try {
    const next = '9.9.10', versions = [V, next];
    addItem(next, { id: 'NEXT-1', title: 'next board src/kit/work-pull/index.ts', priority: 'P1', doneCriterion: 'tests pass' });
    boardsOf('HAND-11', b.ctx()).depsFor(V).prClosed?.(990001); // the reader learns «closed» and keeps it on disk
    setItem(V, 'LAND-REPAIR-990001', { owner: 'HAND-11' }, 'test');
    expect(gh.asked.splice(0)).toEqual(['990001']);
    const target = snapshotTargetOf(sources.resolveGhTarget(undefined, sources.liveGhTargetDeps()));
    const copy = (ageSec: number) => {
      const path = snapshotPath(effectiveInstanceRoot(), { ...target, slug: snapshotSlug(target) });
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify({ v: 1, slug: snapshotSlug(target), fetchedAt: Date.now() - ageSec * 1000, prs: [openPr(990002)] }));
    };
    const gate = () => createReadModel({
      now: () => Date.now(), policy: () => FALLBACK_HQ_GATE_POLICY, stamp: () => JSON.stringify(listChecklist(V)),
      makeCtx: (now) => liveWorkNextContext(now, { localPrsOnly: true, receipts: () => [], verdicts: () => [], lanes: () => undefined, active: () => null, mergeLog: () => ({ log: '', shallow: true }) }),
      boards: (q, ctx) => ({ versions, depsFor: (v) => liveWorkNextBoards(q.seat, { ctx, version: v }).depsFor(v) }), walk: workNextAcrossBoards,
      fact: () => {}, recipeLine: () => '', msgList: () => ({ code: 0, stdout: '', stderr: '' }),
    });
    copy(120);
    const before = b.state();
    gate().run({ query: 'work-next', seat: 'HAND-11', json: false }); // module load is not the walk
    const t0 = performance.now();
    expect(gate().run({ query: 'work-next', seat: 'HAND-11', json: false }).kind).toBe('needs-cli');
    expect(performance.now() - t0).toBeLessThan(1_000);
    copy(86_400); // too old to answer from: the pull refreshes it, not the gate
    expect(gate().run({ query: 'work-next', seat: 'HAND-10', json: false })).toMatchObject({ kind: 'needs-cli', why: expect.stringContaining('open PRs') });
    expect([gh.asked, spawned]).toEqual([[], []]);
    expect(b.state()).toEqual(before);
    const look = lookOnlyDeps(boardsOf('HAND-11', b.ctx()).depsFor(V));
    expect([look.closedConfirmed, look.claimRecheck, peekDeps(look).closeObsoleteRepair]).toEqual([undefined, undefined, look.closeObsoleteRepair]);
  } finally { spy.mockRestore(); gh.restore(); b.done(); }
}, 30_000);

test('a short history does not make an old landed PR «not landed»: it is asked from GitHub; unanswered = left alone', () => {
  const b = repairBoard({ log: `${'c'.repeat(40)}\tnewer (#990009)\n`, shallow: true });
  let answer: string | null = null;
  const gh = github(() => answer);
  try {
    expect(b.ctx().mergedPrs?.()).toEqual({ prs: new Set([990009]), complete: false });
    b.free('FREE-1'); b.free('FREE-2');
    // no answer: unknown, so the cell is neither closed nor counted as landed
    const deps = boardsOf('HAND-12', b.ctx()).depsFor(V);
    expect([deps.prMerged?.(990001), deps.prMerged?.(990009)]).toEqual([false, true]);
    expect(gh.asked).toEqual(['990001']);
    expect(b.status(990001)).toBe('yellow');
    answer = 'MERGED';
    expect(pull('HAND-13', b.ctx())).toMatchObject({ code: 0, cell: { id: expect.stringMatching(/^FREE-/) } });
    expect([b.status(990001), b.status(990002)]).toEqual(['done', 'yellow']);
  } finally { gh.restore(); b.done(); }
});

test('hands asking one after another learn from one merge log which repair cells already landed: no git child per PR, landed ones settle once', () => {
  const b = repairBoard({ log: `${'b'.repeat(40)}\tfix (#990001)\n`, shallow: false });
  const spawned: string[] = [];
  const real = childProcess.spawnSync;
  const spy = spyOn(childProcess, 'spawnSync').mockImplementation(((cmd: string, args?: readonly string[], opts?: object) => {
    spawned.push([cmd, ...(args ?? [])].join(' '));
    return real(cmd, args as string[], opts as never);
  }) as never);
  const settle = spyOn(checklist, 'setItem');
  try {
    for (const id of ['FREE-1', 'FREE-2', 'FREE-3']) b.free(id);
    const ctx = b.ctx();
    for (const seat of ['HAND-11', 'HAND-12', 'HAND-13']) pull(seat, ctx);
    // settled once: the other hands share the first one's older view of the board and must not write again
    expect(settle.mock.calls.filter((c) => c[1] === 'LAND-REPAIR-990001').length).toBe(1);
    expect(b.logs()).toBe(1);
    expect(spawned.filter((c) => /rev-parse --verify|--grep=/.test(c))).toEqual([]);
    expect([b.status(990001), b.status(990002)]).toEqual(['done', 'yellow']);
  } finally { settle.mockRestore(); spy.mockRestore(); b.done(); }
});
