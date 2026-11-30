// RELEASE-ROLLOVER-AT-CUT simulation universe:
// 1. End-to-end release-graph `tickRelease` cut -> real SQLite `rolloverAtCutBoard`:
//    - source board has 0 rollover-eligible yellow remaining after cut (green & known-issue verdicts stay intact)
//    - empty buffer board (0.4.6 at 0.4.5 cut) receives identical cell IDs, preserved evidence, and effective writer
//    - re-injecting the same cut event produces 0 duplicate rollovers (1 cut-rollover ledger row with eventId)
// 2. One-shot reconciliation of already-stranded older boards (0.3.35, 0.3.37, 0.3.39 -> 0.4.1):
//    - records before/after lists (0 eligible remaining in older boards), preserves IDs + evidence, idempotent on re-run
// 3. All 5 required failure & edge paths:
//    - read failure injection -> explicit failure + unmoved recorded
//    - target write failure injection (SQLite trigger abort) -> explicit failure + source items 100% preserved
//    - concurrent cut execution (two competing OS processes) -> 0 duplicates, 0 remaining in source
//    - crash/restart mid-rollover -> retry preserves target items with 0 duplicates and marks run done
//    - empty remaining yellow input (edge) -> 0 moved.
import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { workNext } from '../steward/space/work-next.js';
import { addItem, listChecklist, setItem, setWriterIf, swapOwnerIf } from './checklist.js';
import { nextBoardVersion } from './current-board.js';
import { isRolloverEligible, reconcileStrandedBoards, rolloverAtCutBoard, tryRolloverAtCutBoard } from './cut-rollover.js';
import { createRun, loadRun, markDone, readLedger, tickRelease, type ExecDeps } from './release-graph-exec.js';
import { setSchedule } from './release-schedule.js';
import { nextScheduledVersion } from './working-version.js';

const dirs: string[] = [];
afterEach(() => {
  resetElanousConfigDir();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setupUniverse(prefix: string): { dir: string; stateRoot: string } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  setElanousConfigDir(dir);
  const stateRoot = join(dir, 'state');
  mkdirSync(stateRoot, { recursive: true });
  return { dir, stateRoot };
}

function makeGraphDeps(stateRoot: string, now: () => Date, rolloverAtCut: (version: string) => string[]): ExecDeps {
  return {
    now,
    stateRoot,
    mode: () => 'live',
    probes: {
      now,
      watch: async () => null,
      mtimeMs: () => null,
      readJson: () => ({ sha: 'deadbeef', ok: true }),
      readLines: () => [],
      cells: async () => [],
      idleSeats: async () => [],
      landedCount: async () => 0,
      handsUpCount: async () => 0,
      publishedVersions: async () => [],
      installedVersion: async () => null,
    },
    detect: async () => null,
    start: () => 4242,
    alive: () => false,
    post: () => 'msg#1',
    readNextNotes: () => '# Next\n## What you get\n- Auto rollover at cut\n',
    rolloverAtCut,
  };
}

const CLOCK = {
  rehearsalAt: '2026-12-01T00:00:00.000Z',
  cutAt: '2026-12-01T01:00:00.000Z',
  publishAt: '2026-12-01T02:00:00.000Z',
};

describe('RELEASE-ROLLOVER-AT-CUT simulation universe', () => {
  test('1. end-to-end release-graph cut -> empty buffer board (0.4.5 -> 0.4.6): 0 eligible remaining, ID+evidence+writer preserved, re-inject cut = 0 duplicates', async () => {
    const { stateRoot } = setupUniverse('cut-rollover-e2e-');
    setSchedule('0.4.5', { cutAt: CLOCK.cutAt, landBy: CLOCK.cutAt }, 'OP');
    setSchedule('0.4.6', { cutAt: '2026-12-02T01:00:00.000Z', landBy: '2026-12-02T01:00:00.000Z' }, 'OP');

    // Seed 0.4.5: 2 rollover-eligible yellow cells (with evidence & writer), 1 green, 1 signed known-issue.
    // 0.4.6 is an empty buffer board.
    addItem('0.4.5', { id: 'CELL-CARRY-1', title: 'Carry one', owner: 'OP', priority: 'P0' });
    setItem('0.4.5', 'CELL-CARRY-1', { evidence: 'pr:41001\nreceipt:sha-aaa' }, 'OP');
    expect(setWriterIf('0.4.5', 'CELL-CARRY-1', { expectedOwner: 'OP', expectedWriter: null, to: 'HAND-01', actor: 'OP', reason: 'claim' }).outcome).toBe('swapped');

    addItem('0.4.5', { id: 'CELL-CARRY-2', title: 'Carry two', owner: 'TC', priority: 'P1' });
    setItem('0.4.5', 'CELL-CARRY-2', { evidence: 'pr:41002\nreceipt:sha-bbb' }, 'TC');

    addItem('0.4.5', { id: 'CELL-DONE', title: 'Finished', owner: 'OP', priority: 'P0' });
    setItem('0.4.5', 'CELL-DONE', { status: 'green', evidence: 'pr:41000 merged' }, 'OP');

    addItem('0.4.5', { id: 'CELL-KNOWN', title: 'Known issue verdict', owner: 'OP', priority: 'P0', dispatchKind: 'decision' });
    setItem('0.4.5', 'CELL-KNOWN', { disposition: 'known-issue', evidence: 'waived for 0.4.5' }, 'OP');

    expect(listChecklist('0.4.6').items).toEqual([]);

    let t = Date.parse('2026-12-01T00:30:00.000Z');
    const now = () => new Date(t);
    createRun(stateRoot, { version: '0.4.5', quick: true, clock: CLOCK }, now());

    let rolloverCalls = 0;
    const deps = makeGraphDeps(stateRoot, now, (v) => {
      rolloverCalls++;
      const next = nextScheduledVersion(v) ?? nextBoardVersion(v);
      return [...rolloverAtCutBoard({ from: v, to: next, by: 'release-graph' }).moved];
    });

    // Before cut finishes: rollover does not run.
    await tickRelease('0.4.5', deps);
    expect(rolloverCalls).toBe(0);
    expect(listChecklist('0.4.5').items.filter(isRolloverEligible)).toHaveLength(2);

    // Cut completes -> tickRelease triggers automatic rollover into empty buffer board 0.4.6.
    t = Date.parse('2026-12-01T01:05:00.000Z');
    markDone(stateRoot, '0.4.5', 'cut', 'REL', 'cut sha deadbeef', now());
    await tickRelease('0.4.5', deps);

    expect(rolloverCalls).toBe(1);
    const run = loadRun(stateRoot, '0.4.5')!;
    expect(run.rolloverAtCutDone).toBe(true);
    expect(run.cutRolloverEventId).toContain('cut:0.4.5:');

    // Previous board 0.4.5 has 0 rollover-eligible yellow remaining; green & known-issue preserved.
    const fromAfter = listChecklist('0.4.5').items;
    expect(fromAfter.filter(isRolloverEligible)).toEqual([]);
    expect(fromAfter.map((i) => `${i.id}:${i.status}`).sort()).toEqual(['CELL-DONE:green', 'CELL-KNOWN:yellow']);

    // Next empty buffer board 0.4.6 received both cells with identical IDs, evidence, and writer.
    const toAfter = listChecklist('0.4.6').items;
    expect(toAfter.map((i) => i.id).sort()).toEqual(['CELL-CARRY-1', 'CELL-CARRY-2']);
    expect(toAfter.find((i) => i.id === 'CELL-CARRY-1')?.evidence).toBe('pr:41001\nreceipt:sha-aaa');
    expect(toAfter.find((i) => i.id === 'CELL-CARRY-1')?.writer?.seat).toBe('HAND-01');
    expect(toAfter.find((i) => i.id === 'CELL-CARRY-2')?.evidence).toBe('pr:41002\nreceipt:sha-bbb');

    // Re-inject same cut event (markDone + tickRelease) -> 0 duplicate marked / cut-rollover rows.
    t += 60_000;
    markDone(stateRoot, '0.4.5', 'cut', 'REL', 'cut sha deadbeef', now());
    await tickRelease('0.4.5', deps);
    const directRetry = rolloverAtCutBoard({ from: '0.4.5', to: '0.4.6', cutEventId: run.cutRolloverEventId });
    expect(rolloverCalls).toBe(1);
    expect(directRetry.moved).toEqual([]);
    expect(directRetry.remainingEligibleInSource).toBe(0);
    expect(readLedger(stateRoot, '0.4.5').filter((e) => e.kind === 'marked')).toHaveLength(1);
    expect(readLedger(stateRoot, '0.4.5').filter((e) => e.kind === 'cut-rollover')).toHaveLength(1);
    expect(listChecklist('0.4.6').items).toHaveLength(2);

    // Live workNext on cut board 0.4.5 never re-dispatches rolled-over cells; workNext on 0.4.6 claims carried work.
    const makePullDeps = (version: string) => ({
      now: () => t,
      version,
      cells: () => listChecklist(version).items,
      scopeOf: (s: string) => (s === 'HAND-02' || s === 'HAND-01' || s === 'TC' ? 'TC' : 'OP'),
      lastActiveMs: () => t,
      isCoordinator: (s: string) => s === 'OP' || s === 'TC',
      swap: (id: string, input: { expectedOwner: string | null; to: string; actor: string; reason: string }) =>
        swapOwnerIf(version, id, input),
      setWriter: (id: string, input: { expectedOwner: string | null; expectedWriter: string | null; to: string | null; actor: string; reason: string }) =>
        setWriterIf(version, id, input),
    });
    const oldBoardPull = workNext('HAND-02', makePullDeps('0.4.5'));
    expect(oldBoardPull.code).toBe(3);
    const nextBoardPull = workNext('HAND-02', makePullDeps('0.4.6'));
    expect(nextBoardPull.code).toBe(0);
    if (nextBoardPull.code === 0) expect(nextBoardPull.cell.id).toBe('CELL-CARRY-2');
  });

  test('2. one-shot reconciliation of stranded older boards (0.3.35, 0.3.37, 0.3.39 -> 0.4.1) records before/after and is idempotent', () => {
    setupUniverse('cut-rollover-stranded-');
    addItem('0.3.35', { id: 'STRAND-35', title: 'Old 35', owner: 'OP', priority: 'P1' });
    setItem('0.3.35', 'STRAND-35', { evidence: 'ev-35' }, 'OP');
    addItem('0.3.37', { id: 'STRAND-37', title: 'Old 37', owner: 'TC', priority: 'P0' });
    setItem('0.3.37', 'STRAND-37', { evidence: 'ev-37' }, 'TC');
    addItem('0.3.39', { id: 'STRAND-39', title: 'Old 39', owner: 'OP', priority: 'P1' });
    setItem('0.3.39', 'STRAND-39', { evidence: 'ev-39' }, 'OP');
    // Pre-seed a duplicate already copied to 0.4.1 to prove dedup without duplication.
    addItem('0.3.39', { id: 'STRAND-DUP', title: 'Already moved', owner: 'OP', priority: 'P1' });
    addItem('0.4.1', { id: 'STRAND-DUP', title: 'Already moved', owner: 'OP', priority: 'P1' }, { allowDuplicateId: true });

    const first = reconcileStrandedBoards({ currentVersion: '0.4.1' });
    expect(first.ok).toBe(true);
    expect(first.before).toEqual([
      { version: '0.3.35', eligibleIds: ['STRAND-35'] },
      { version: '0.3.37', eligibleIds: ['STRAND-37'] },
      { version: '0.3.39', eligibleIds: ['STRAND-39', 'STRAND-DUP'] },
    ]);
    expect(first.after).toEqual([
      { version: '0.3.35', eligibleIds: [] },
      { version: '0.3.37', eligibleIds: [] },
      { version: '0.3.39', eligibleIds: [] },
    ]);
    expect(first.moved.map((m) => `${m.from}:${m.id}:${m.evidence}`)).toEqual([
      '0.3.35:STRAND-35:ev-35',
      '0.3.37:STRAND-37:ev-37',
      '0.3.39:STRAND-39:ev-39',
    ]);
    expect(first.skippedDuplicates).toEqual([{ from: '0.3.39', id: 'STRAND-DUP' }]);
    expect(listChecklist('0.4.1').items.map((i) => i.id).sort()).toEqual(['STRAND-35', 'STRAND-37', 'STRAND-39', 'STRAND-DUP']);

    // Re-running reconciliation produces 0 moves and 0 duplicates.
    const second = reconcileStrandedBoards({ currentVersion: '0.4.1' });
    expect(second.ok).toBe(true);
    expect(second.moved).toEqual([]);
    expect(second.skippedDuplicates).toEqual([]);
    expect(listChecklist('0.4.1').items).toHaveLength(4);
  });

  test('3. failure & edge paths: read failure · write failure rollback · concurrent cut processes · crash/restart retry · empty board', async () => {
    const { dir, stateRoot } = setupUniverse('cut-rollover-fail-');

    // (a) Read failure injection -> explicit failure recorded, 0 partial writes.
    const readFail = tryRolloverAtCutBoard({
      from: '0.4.1', to: '0.4.2', cutEventId: 'cut:read-fail',
      deps: { readChecklist: () => { throw new Error('injected-read-error'); } },
    });
    expect(readFail).toMatchObject({ ok: false, stage: 'read', error: 'injected-read-error', unmoved: [] });

    // (b) Target write failure injection (SQLite trigger abort) -> failure + unmoved recorded + source 100% preserved.
    addItem('0.4.1', { id: 'WF-A', title: 'Write fail A', owner: 'OP', priority: 'P0' });
    addItem('0.4.1', { id: 'WF-B', title: 'Write fail B', owner: 'OP', priority: 'P1' });
    const db = new Database(join(dir, 'release', 'features.sqlite'));
    db.run("CREATE TRIGGER abort_wf_b BEFORE UPDATE OF version ON assignments WHEN OLD.feature_id = 'WF-B' BEGIN SELECT RAISE(ABORT, 'injected-write-abort'); END");
    db.close();

    const writeFail = tryRolloverAtCutBoard({ from: '0.4.1', to: '0.4.2', cutEventId: 'cut:write-fail' });
    expect(writeFail).toMatchObject({ ok: false, stage: 'write', unmoved: ['WF-A', 'WF-B'] });
    expect(writeFail.ok === false && writeFail.error).toContain('injected-write-abort');
    expect(listChecklist('0.4.1').items.map((i) => i.id).sort()).toEqual(['WF-A', 'WF-B']);
    expect(listChecklist('0.4.2').items).toEqual([]);

    const dbDrop = new Database(join(dir, 'release', 'features.sqlite'));
    dbDrop.run('DROP TRIGGER abort_wf_b');
    dbDrop.close();

    // (c) Concurrent cut execution (two competing OS processes) -> 0 duplicates, 0 remaining in source.
    const script = [
      "import { setElanousConfigDir } from './src/elanous-config-dir.ts';",
      "import { rolloverAtCutBoard } from './src/release-loop/cut-rollover.ts';",
      `setElanousConfigDir(${JSON.stringify(dir)});`,
      "console.log(JSON.stringify(rolloverAtCutBoard({ from: '0.4.1', to: '0.4.2', cutEventId: 'cut:race' }).moved));",
    ].join(' ');
    const spawnRace = () => Bun.spawn([process.execPath, '-e', script], { cwd: process.cwd(), env: process.env, stdout: 'pipe', stderr: 'pipe' });
    const p1 = spawnRace();
    const p2 = spawnRace();
    const [e1, e2, o1, o2, r1, r2] = await Promise.all([
      p1.exited, p2.exited,
      new Response(p1.stdout).text(), new Response(p2.stdout).text(),
      new Response(p1.stderr).text(), new Response(p2.stderr).text(),
    ]);
    expect([e1, e2], `${r1}\n${r2}`).toEqual([0, 0]);
    const combinedMoved = [...(JSON.parse(o1) as string[]), ...(JSON.parse(o2) as string[])].sort();
    expect(combinedMoved).toEqual(['WF-A', 'WF-B']);
    expect(listChecklist('0.4.1').items.filter(isRolloverEligible)).toEqual([]);
    expect(listChecklist('0.4.2').items.map((i) => i.id).sort()).toEqual(['WF-A', 'WF-B']);

    // (d) Mid-rollover crash/restart: SQLite commits rollover then crashes before RunState saves `rolloverAtCutDone` ->
    //     restart re-runs tickRelease cleanly with 0 duplicates and marks rolloverAtCutDone = true.
    addItem('0.4.3', { id: 'CRASH-1', title: 'Crash resume cell', owner: 'OP', priority: 'P0' });
    setItem('0.4.3', 'CRASH-1', { evidence: 'ev-crash-1' }, 'OP');
    let nowMs = Date.parse('2026-12-01T01:05:00.000Z');
    createRun(stateRoot, { version: '0.4.3', quick: true, clock: CLOCK }, new Date(nowMs));
    markDone(stateRoot, '0.4.3', 'cut', 'REL', 'cut sha cafe', new Date(nowMs));
    let crashOnce = true;
    const crashDeps = makeGraphDeps(stateRoot, () => new Date(nowMs), (v) => {
      const res = rolloverAtCutBoard({ from: v, to: '0.4.4', by: 'release-graph' });
      if (crashOnce) {
        crashOnce = false;
        throw new Error('simulated-restart-after-commit');
      }
      return [...res.moved];
    });
    await tickRelease('0.4.3', crashDeps);
    expect(loadRun(stateRoot, '0.4.3')!.rolloverAtCutDone).toBeFalsy();
    // Restart tick: SQLite already moved CRASH-1; retry observes 0 remaining, moves [], marks done, 0 duplicates.
    nowMs += 60_000;
    await tickRelease('0.4.3', crashDeps);
    expect(loadRun(stateRoot, '0.4.3')!.rolloverAtCutDone).toBe(true);
    expect(listChecklist('0.4.3').items.filter(isRolloverEligible)).toEqual([]);
    expect(listChecklist('0.4.4').items.map((i) => `${i.id}:${i.evidence}`)).toEqual(['CRASH-1:ev-crash-1']);

    // (e) Empty remaining yellow input (edge) -> 0 moved.
    addItem('0.4.7', { id: 'ONLY-GREEN', title: 'Already green', owner: 'OP', priority: 'P1' });
    setItem('0.4.7', 'ONLY-GREEN', { status: 'green', evidence: 'done' }, 'OP');
    const emptyRes = rolloverAtCutBoard({ from: '0.4.7', to: '0.4.8', cutEventId: 'cut:empty' });
    expect(emptyRes.moved).toEqual([]);
    expect(emptyRes.remainingEligibleInSource).toBe(0);
    expect(listChecklist('0.4.8').items).toEqual([]);

    // (f) Independent ID conflict: target already holds an unrelated cell with the same ID ->
    //     explicit failure + atomic rollback preserves 100% of source & target.
    addItem('0.4.8', { id: 'CLEAN-1', title: 'Clean source cell', owner: 'OP', priority: 'P1' });
    addItem('0.4.8', { id: 'CONFLICT-1', title: 'Source cell', owner: 'OP', priority: 'P0' });
    addItem('0.4.9', { id: 'CONFLICT-1', title: 'Unrelated target cell', owner: 'TC', priority: 'P0' }, { allowDuplicateId: true });
    const conflictRes = tryRolloverAtCutBoard({ from: '0.4.8', to: '0.4.9', cutEventId: 'cut:conflict' });
    expect(conflictRes).toMatchObject({ ok: false, stage: 'write', unmoved: ['CLEAN-1', 'CONFLICT-1'] });
    expect(conflictRes.ok === false && conflictRes.error).toContain('이월 충돌');
    expect(listChecklist('0.4.8').items.map((i) => i.id).sort()).toEqual(['CLEAN-1', 'CONFLICT-1']);
    expect(listChecklist('0.4.9').items.map((i) => `${i.id}:${i.title}`)).toEqual(['CONFLICT-1:Unrelated target cell']);
  });
});
