// HAND-RELEASE-SANITIZE — sim scene: a shared hand finishes a cell → the return ritual → another coordinator's cell is pulled
// by the same hand, and nothing of the first cell is left (worktree · process · claim · cell mail) while its unpushed work is
// kept on an archive branch. Real git and real processes in a temp tree; the board and the mail store are in-memory.
// Seat names are synthetic (ZZ-H-07 · CO-A · CO-B) — expectations are literals, not product constants.
import { afterAll, describe, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  archiveBranchName, isInside, isReleasableHand, namesCell, loadHandReleasePolicy, parseHandReleasePolicy, readbackAfterRelease, releaseHand, releaseHeldBoards, releaseWorkingVersion, clearWriterWithLease, WORKING_BOARD_UNKNOWN,
  type HandClaim, type HandMail, type HandReleaseDeps, type HandReleaseReport,
} from './index.js';
import { archiveWorktree, findWorktrees, inTestUniverse, liveHandReleaseDeps, releaseBoardWiring, processesUnder, releaseHandLive, removeLinkedWorktree, runWorkReleaseCli, stopPid } from './live.js';
import { firstTurnIn } from '../../loops/op-pulse-live.js';

const ENV = { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' };
const g = (cwd: string, ...args: string[]): string => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return String(r.stdout).trim();
};

const POLICY_TEXT = `version: 1
on: [blocked, released]
seats: ['*-H-*', 'HAND-*']
seats_dir: seats
worktree_depth: 4
archive_prefix: archive/hand-release
reset: { eln: /new, codex: new-session, claude-code: new-session }
secret_globs: ['.env', '.env.*', '*.secret', '*.token', '.cell-env*']
`;

const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

describe('hand-release policy', () => {
  test('the shipped file parses and names the hand globs', () => {
    const p = loadHandReleasePolicy();
    expect(p.on).toEqual(['blocked', 'released']);
    expect(p.seats).toEqual(['*-H-*', 'HAND-*']);
    expect(p.worktreeDepth).toBe(4);
  });
  test('only shared hands are releasable', () => {
    const p = parseHandReleasePolicy(POLICY_TEXT);
    expect(isReleasableHand('zz-h-07', p)).toBe(true);
    expect(isReleasableHand('HAND-03', p)).toBe(true);
    expect(isReleasableHand('CO-A', p)).toBe(false);
    expect(isReleasableHand('', p)).toBe(false);
  });
  test('bad files are named', () => {
    expect(() => parseHandReleasePolicy(POLICY_TEXT.replace('[blocked, released]', '[finished]'))).toThrow('on «finished»');
    expect(() => parseHandReleasePolicy(POLICY_TEXT.replace('worktree_depth: 4', 'worktree_depth: 0'))).toThrow('worktree_depth');
  });
  test('cell names in branches and folders', () => {
    expect(namesCell('feat/cell-a-local wt', 'CELL-A')).toBe(true);
    expect(namesCell('feat/cell-ab', 'CELL-A')).toBe(false);
    expect(namesCell('feat/other b', 'CELL-A')).toBe(false);
  });
  test('archive names and path containment', () => {
    expect(archiveBranchName('archive/hand-release', 'ZZ-H-07', 'CELL-A wt', new Date('2026-11-29T03:04:05Z'))).toBe('archive/hand-release/zz-h-07/cell-a-wt-20261129t0304');
    expect(isInside('/x/seats/HAND-1/a', '/x/seats/HAND-1')).toBe(true);
    expect(isInside('/x/seats/HAND-10/a', '/x/seats/HAND-1')).toBe(false);
  });
  test('a coordinator or an event outside the policy is skipped untouched', () => {
    const p = parseHandReleasePolicy(POLICY_TEXT);
    const never = new Proxy({}, { get: (_t, k) => (k === 'now' ? () => new Date('2026-11-29T03:00:00Z') : () => { throw new Error(`touched ${String(k)}`); }) }) as HandReleaseDeps;
    expect(releaseHand({ seat: 'CO-A', cell: 'CELL-A', event: 'released' }, p, never)).toMatchObject({ status: 'skipped', reason: 'CO-A is not a shared pool hand', errors: [] });
    expect(releaseHand({ seat: 'ZZ-H-07', cell: 'CELL-A', event: 'done' }, p, never)).toMatchObject({ status: 'skipped', reason: 'event done not in policy on' });
  });
});

describe('sim: cell ends → return ritual → another coordinator pulls the hand', () => {
  test('no worktree, process, claim or cell mail left · unpushed work kept', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hand-release-sim-')); roots.push(root);
    const origin = join(root, 'origin.git'); const repo = join(root, 'repo');
    spawnSync('git', ['init', '-q', '--bare', '-b', 'main', origin], { env: ENV });
    spawnSync('git', ['init', '-q', '-b', 'main', repo], { env: ENV });
    writeFileSync(join(repo, 'a.txt'), 'base\n'); g(repo, 'add', '-A'); g(repo, 'commit', '-q', '-m', 'base');
    g(repo, 'remote', 'add', 'origin', origin); g(repo, 'push', '-q', 'origin', 'main');
    const seatDir = join(root, 'seats', 'ZZ-H-07'); mkdirSync(join(seatDir, '.claude', 'wt'), { recursive: true });
    writeFileSync(join(seatDir, '.cell-env'), 'X=1\n'); writeFileSync(join(seatDir, 'notes.md'), 'n\n');
    // worktree A: pushed, clean · worktree B: one unpushed commit and an unsaved file.
    const wtA = join(seatDir, 'wt-a'); const wtB = join(seatDir, '.claude', 'wt', 'b');
    g(repo, 'worktree', 'add', '-q', '-b', 'feat/cell-a-pushed', wtA, 'main');
    writeFileSync(join(wtA, 'p.txt'), 'pushed\n'); g(wtA, 'add', '-A'); g(wtA, 'commit', '-q', '-m', 'pushed'); g(wtA, 'push', '-q', 'origin', 'feat/cell-a-pushed');
    g(repo, 'worktree', 'add', '-q', '-b', 'feat/cell-a-local', wtB, 'main');
    writeFileSync(join(wtB, 'c.txt'), 'committed\n'); g(wtB, 'add', '-A'); g(wtB, 'commit', '-q', '-m', 'local only');
    writeFileSync(join(wtB, 'u.txt'), 'unsaved\n');
    // a child left running inside worktree B.
    const child = spawn('sleep', ['30'], { cwd: wtB, stdio: 'ignore' });
    const exited = new Promise<string | null>((res) => child.on('exit', (_c, sig) => res(sig)));
    await new Promise((r) => setTimeout(r, 200));

    const board = new Map<string, HandClaim>([
      ['CELL-A', { cell: 'CELL-A', status: 'yellow', owner: 'ZZ-H-07', writer: 'ZZ-H-07' }],
      ['CELL-B', { cell: 'CELL-B', status: 'yellow', owner: 'CO-B', writer: null }],
    ]);
    const inbox: HandMail[] = [
      { id: 11, from: 'CO-A', body: 'CELL-A: review note on the parser' },
      { id: 12, from: 'CO-B', body: 'unrelated ping' },
      { id: 13, from: 'CO-A', body: 'see refs', refs: ['CELL-A'] },
    ];
    const outbox: Array<{ to: string; body: string }> = []; const acked: number[] = []; const resets: string[] = []; const ledger: HandReleaseReport[] = [];
    const deps: HandReleaseDeps = {
      now: () => new Date('2026-11-29T03:10:00Z'),
      claim: (c) => board.get(c) ?? null,
      heldCells: (seat, except) => [...board.values()].filter((c) => c.cell !== except && (c.owner === seat || c.writer === seat)).map((c) => c.cell),
      clearWriter: (c) => { const cur = board.get(c.cell)!; if (cur.writer !== c.writer) return 'lost'; board.set(c.cell, { ...cur, writer: null }); return 'swapped'; },
      returnOwner: (c, to) => { const cur = board.get(c.cell)!; if (cur.owner !== c.owner) return 'lost'; board.set(c.cell, { ...cur, owner: to }); return 'swapped'; },
      coordinatorOf: () => 'CO-A',
      seatDir: () => seatDir,
      worktrees: (d) => findWorktrees(d, 4, join(root, 'seats')),
      archive: (wt, b) => archiveWorktree(wt, b, 'sim archive'),
      removeWorktree: removeLinkedWorktree,
      processesUnder: (r) => processesUnder(r),
      stop: stopPid,
      unreadMail: () => inbox.filter((m) => !acked.includes(m.id)),
      forwardMail: (_s, m, to) => { outbox.push({ to, body: m.body }); acked.push(m.id); return 100 + m.id; },
      runtimeOf: () => 'codex',
      requestReset: (s, how) => { resets.push(`${s} ${how}`); return true; },
      listDir: (d) => readdirSync(d),
      record: (r) => { ledger.push(r); },
    };

    const report = releaseHand({ seat: 'ZZ-H-07', cell: 'CELL-A', event: 'released' }, parseHandReleasePolicy(POLICY_TEXT), deps);

    expect(report.errors).toEqual([]);
    expect(report.status).toBe('done');
    // ① claim released to unowned
    expect(report.claim).toEqual({ writer: 'swapped', owner: 'swapped' });
    expect(board.get('CELL-A')).toEqual({ cell: 'CELL-A', status: 'yellow', owner: null, writer: null });
    // ⑥ only the cell's mail moved, and it was acked on the hand
    expect(outbox).toEqual([{ to: 'CO-A', body: 'CELL-A: review note on the parser' }, { to: 'CO-A', body: 'see refs' }]);
    expect(acked).toEqual([11, 13]);
    // ④ the child inside the worktree was stopped by its exact PID
    expect(report.stopped).toEqual([child.pid!]);
    expect(await exited).toBe('SIGTERM');
    // ② both trees removed · only the one with unsaved / unpushed work archived, and the archive holds both files
    expect(report.worktrees?.map((w) => [w.branch, w.removed, w.archived ?? null]).sort()).toEqual([
      ['feat/cell-a-local', true, 'archive/hand-release/zz-h-07/cell-a-b-20261129t0310'],
      ['feat/cell-a-pushed', true, null],
    ]);
    expect(existsSync(wtA)).toBe(false); expect(existsSync(wtB)).toBe(false);
    expect(g(repo, 'show', 'archive/hand-release/zz-h-07/cell-a-b-20261129t0310:u.txt')).toBe('unsaved');
    expect(g(repo, 'show', 'archive/hand-release/zz-h-07/cell-a-b-20261129t0310:c.txt')).toBe('committed');
    // ③ reset requested with the runtime's word · ⑤ the per-cell env file listed (not the notes)
    expect(resets).toEqual(['ZZ-H-07 new-session']);
    expect(report.secretFiles).toEqual(['.cell-env']);
    expect(ledger.length).toBe(1);

    // another coordinator's cell: the same hand is handed CELL-B — nothing of CELL-A is left on it.
    board.set('CELL-B', { ...board.get('CELL-B')!, writer: 'ZZ-H-07' });
    expect(findWorktrees(seatDir, 4, join(root, 'seats'))).toEqual([]);
    expect(processesUnder([wtA, wtB])).toEqual([]);
    expect([...board.values()].filter((c) => c.owner === 'ZZ-H-07' || c.writer === 'ZZ-H-07').map((c) => c.cell)).toEqual(['CELL-B']);
    expect(deps.unreadMail('ZZ-H-07').map((m) => m.id)).toEqual([12]);
    expect(g(repo, 'worktree', 'list', '--porcelain').includes('seats/ZZ-H-07')).toBe(false);
  }, 30_000);

  test('a tree whose work cannot be kept is never removed', () => {
    const p = parseHandReleasePolicy(POLICY_TEXT);
    const removed: string[] = [];
    const report = releaseHand({ seat: 'ZZ-H-07', cell: 'CELL-A', event: 'blocked' }, p, {
      now: () => new Date('2026-11-29T03:10:00Z'), claim: () => null, heldCells: () => [], clearWriter: () => 'missing', returnOwner: () => 'missing', coordinatorOf: () => 'CO-A',
      seatDir: () => '/sim/seats/ZZ-H-07', worktrees: () => [{ path: '/sim/seats/ZZ-H-07/wt', branch: 'feat/x', head: 'abc', dirty: true, unpushed: 0, ignored: false }],
      archive: () => { throw new Error('disk full'); }, removeWorktree: (w) => { removed.push(w.path); }, processesUnder: () => [], stop: () => true,
      unreadMail: () => [], forwardMail: () => 0, runtimeOf: () => undefined, requestReset: () => true, listDir: () => [], record: () => undefined,
    });
    expect(removed).toEqual([]);
    expect(report.status).toBe('partial');
    expect(report.worktrees).toEqual([{ path: '/sim/seats/ZZ-H-07/wt', branch: 'feat/x', removed: false, error: 'archive: disk full' }]);
    // ⑤ unknown runtime: no guessed /new · ④ coordinator known here, so no coordinator error
    expect(report.reset).toEqual({ how: 'unknown', requested: false });
  });

  test('① a tree with git-ignored files is kept (marked), not archived or removed, and its processes stay', () => {
    const root = mkdtempSync(join(tmpdir(), 'hand-release-ign-')); roots.push(root);
    const repo = join(root, 'repo'); spawnSync('git', ['init', '-q', '-b', 'main', repo], { env: ENV });
    writeFileSync(join(repo, '.gitignore'), '*.log\n'); g(repo, 'add', '-A'); g(repo, 'commit', '-q', '-m', 'base');
    const seatDir = join(root, 'seats', 'ZZ-H-07'); mkdirSync(seatDir, { recursive: true });
    const wt = join(seatDir, 'wt-i'); g(repo, 'worktree', 'add', '-q', '-b', 'feat/cell-a-ign', wt, 'main');
    writeFileSync(join(wt, 'run.log'), 'only here\n');
    const found = findWorktrees(seatDir, 4, join(root, 'seats'));
    expect(found.map((w) => [w.branch, w.ignored, w.dirty])).toEqual([['feat/cell-a-ign', true, false]]);
    const removed: string[] = []; const archived: string[] = []; const asked: string[][] = [];
    const report = releaseHand({ seat: 'ZZ-H-07', cell: 'CELL-A', event: 'released' }, parseHandReleasePolicy(POLICY_TEXT), {
      now: () => new Date('2026-11-29T03:10:00Z'), claim: () => null, heldCells: () => [], clearWriter: () => 'missing', returnOwner: () => 'missing', coordinatorOf: () => 'CO-A',
      seatDir: () => seatDir, worktrees: (d) => findWorktrees(d, 4, join(root, 'seats')),
      archive: (w) => { archived.push(w.path); return 'x'; }, removeWorktree: (w) => { removed.push(w.path); removeLinkedWorktree(w); },
      processesUnder: (r) => { asked.push([...r]); return []; }, stop: () => true,
      unreadMail: () => [], forwardMail: () => 0, runtimeOf: () => 'eln', requestReset: () => true, listDir: () => [], record: () => undefined,
    });
    expect(report.status).toBe('partial');
    expect(report.worktrees).toEqual([{ path: wt, branch: 'feat/cell-a-ign', removed: false, kept: 'ignored-files' }]);
    expect(removed).toEqual([]); expect(archived).toEqual([]); expect(asked).toEqual([]);
    expect(readFileSync(join(wt, 'run.log'), 'utf8')).toBe('only here\n');
  });

  test('② a symbolic link out of the hand folder is never followed — the outside tree survives', () => {
    const root = mkdtempSync(join(tmpdir(), 'hand-release-link-')); roots.push(root);
    const repo = join(root, 'repo'); spawnSync('git', ['init', '-q', '-b', 'main', repo], { env: ENV });
    writeFileSync(join(repo, 'a.txt'), 'a\n'); g(repo, 'add', '-A'); g(repo, 'commit', '-q', '-m', 'base');
    const outside = join(root, 'elsewhere', 'tree'); mkdirSync(join(root, 'elsewhere'), { recursive: true });
    g(repo, 'worktree', 'add', '-q', '-b', 'feat/cell-a-outside', outside, 'main');
    const seatDir = join(root, 'seats', 'ZZ-H-07'); mkdirSync(seatDir, { recursive: true });
    symlinkSync(outside, join(seatDir, 'wt-link'));
    symlinkSync(join(root, 'elsewhere'), join(seatDir, 'dir-link'));
    expect(findWorktrees(seatDir, 4, join(root, 'seats'))).toEqual([]);
    expect(existsSync(join(outside, 'a.txt'))).toBe(true);
  });

  test('② a hand folder that is itself a link out of the seats root is refused — nothing cleared, partial', () => {
    const root = mkdtempSync(join(tmpdir(), 'hand-release-dirlink-')); roots.push(root);
    const repo = join(root, 'repo'); spawnSync('git', ['init', '-q', '-b', 'main', repo], { env: ENV });
    writeFileSync(join(repo, 'a.txt'), 'a\n'); g(repo, 'add', '-A'); g(repo, 'commit', '-q', '-m', 'base');
    const outside = join(root, 'elsewhere'); mkdirSync(outside, { recursive: true });
    const outsideTree = join(outside, 'wt-x'); g(repo, 'worktree', 'add', '-q', '-b', 'feat/cell-a-x', outsideTree, 'main');
    mkdirSync(join(root, 'seats'), { recursive: true });
    const seatDir = join(root, 'seats', 'ZZ-H-07'); symlinkSync(outside, seatDir);
    expect(() => findWorktrees(seatDir, 4, join(root, 'seats'))).toThrow('is a link or not a directory — refused');
    expect(() => findWorktrees(outside, 4, join(root, 'seats'))).toThrow('is not inside the seats root');
    // a link on the way (seats/grp → outside) with a real folder behind it is refused as well
    mkdirSync(join(outside, 'ZZ-H-08')); symlinkSync(outside, join(root, 'seats', 'grp'));
    expect(() => findWorktrees(join(root, 'seats', 'grp', 'ZZ-H-08'), 4, join(root, 'seats'))).toThrow('outside the seats root');
    const removed: string[] = [];
    const report = releaseHand({ seat: 'ZZ-H-07', cell: 'CELL-A', event: 'released' }, parseHandReleasePolicy(POLICY_TEXT), {
      now: () => new Date('2026-11-29T03:10:00Z'), claim: () => null, heldCells: () => [], clearWriter: () => 'missing', returnOwner: () => 'missing', coordinatorOf: () => 'CO-A',
      seatDir: () => seatDir, worktrees: (d) => findWorktrees(d, 4, join(root, 'seats')),
      archive: () => 'x', removeWorktree: (w) => { removed.push(w.path); }, processesUnder: () => [], stop: () => true,
      unreadMail: () => [], forwardMail: () => 0, runtimeOf: () => 'eln', requestReset: () => true, listDir: () => [], record: () => undefined,
    });
    expect(report.status).toBe('partial');
    expect(report.worktrees).toEqual([]);
    expect(removed).toEqual([]);
    expect(report.errors.length).toBe(1);
    expect(report.errors[0]!.startsWith('worktrees: hand folder ')).toBe(true);
    expect(existsSync(join(outsideTree, 'a.txt'))).toBe(true);
  });

  test('③ every live entry point refuses inside a test run', async () => {
    expect(process.env.NODE_ENV).toBe('test');
    expect(inTestUniverse()).toBe(true);
    expect(releaseHandLive({ seat: 'ZZ-H-07', cell: 'CELL-A', event: 'released' })).toBeNull();
    expect(() => liveHandReleaseDeps(parseHandReleasePolicy(POLICY_TEXT))).toThrow('refused in a test run');
    const errs: string[] = []; const orig = console.error; console.error = (m: unknown) => { errs.push(String(m)); };
    try { expect(await runWorkReleaseCli('CELL-A', { seat: 'ZZ-H-07' })).toBe(2); } finally { console.error = orig; }
    expect(errs).toEqual(['work release: refused in a test run (NODE_ENV=test) — the live ritual never touches a real seat from a test']);
  });

  test('④ an unknown coordinator = partial, the cell mail stays with the hand', () => {
    const forwarded: number[] = [];
    const report = releaseHand({ seat: 'ZZ-H-07', cell: 'CELL-A', event: 'released' }, parseHandReleasePolicy(POLICY_TEXT), {
      now: () => new Date('2026-11-29T03:10:00Z'), claim: () => null, heldCells: () => [], clearWriter: () => 'missing', returnOwner: () => 'missing', coordinatorOf: () => '',
      seatDir: () => '/sim/seats/ZZ-H-07', worktrees: () => [], archive: () => 'x', removeWorktree: () => undefined, processesUnder: () => [], stop: () => true,
      unreadMail: () => [{ id: 21, from: 'CO-A', body: 'CELL-A note' }], forwardMail: (_s, m) => { forwarded.push(m.id); return 1; },
      runtimeOf: () => 'codex', requestReset: () => true, listDir: () => [], record: () => undefined,
    });
    expect(report.status).toBe('partial');
    expect(report.errors).toEqual(['coordinator: unknown — the cell mail stays with the hand (not forwarded)']);
    expect(forwarded).toEqual([]);
    expect(report.reset).toEqual({ how: 'new-session', requested: true });
  });

  test('④ a failed forward is an error', () => {
    const report = releaseHand({ seat: 'ZZ-H-07', cell: 'CELL-A', event: 'released' }, parseHandReleasePolicy(POLICY_TEXT), {
      now: () => new Date('2026-11-29T03:10:00Z'), claim: () => null, heldCells: () => [], clearWriter: () => 'missing', returnOwner: () => 'missing', coordinatorOf: () => 'CO-A',
      seatDir: () => '/sim/seats/ZZ-H-07', worktrees: () => [], archive: () => 'x', removeWorktree: () => undefined, processesUnder: () => [], stop: () => true,
      unreadMail: () => [{ id: 22, from: 'CO-A', body: 'CELL-A note' }], forwardMail: () => { throw new Error('store locked'); },
      runtimeOf: () => 'eln', requestReset: () => true, listDir: () => [], record: () => undefined,
    });
    expect(report.status).toBe('partial');
    expect(report.errors).toEqual(['mail #22: store locked']);
  });
});

describe("HAND-RELEASE-MULTI-BOARD ① releaseHeldBoards", () => {
  test("the called-for board, the working board and every scheduled board, deduped, boards only", () => {
    expect(releaseHeldBoards("0.4.3", "0.4.2", ["0.4.4", "0.4.3", "not-a-board", "0.4.5"], (v) => /^0\.4\.\d+$/u.test(v))).toEqual(["0.4.3", "0.4.2", "0.4.4", "0.4.5"]);
    expect(releaseHeldBoards("  ", "0.4.2", [], () => true)).toEqual(["0.4.2"]);
  });
  test("multi-board — another cell on a later board still protects its trees (the working board no longer clears them)", () => {
    const p = parseHandReleasePolicy(POLICY_TEXT);
    const removed: string[] = [];
    const report = releaseHand({ seat: "ZZ-H-07", cell: "CELL-A", event: "released" }, p, {
      now: () => new Date("2026-11-29T03:10:00Z"), claim: () => null, heldCells: () => ["CELL-D"], clearWriter: () => "missing", returnOwner: () => "missing", coordinatorOf: () => "CO-A",
      seatDir: () => "/sim/seats/ZZ-H-07",
      worktrees: () => [
        { path: "/sim/seats/ZZ-H-07/wt-a", branch: "feat/cell-a-fix", head: "a1", dirty: false, unpushed: 0, ignored: false },
        { path: "/sim/seats/ZZ-H-07/wt-d", branch: "feat/cell-d-fix", head: "d1", dirty: false, unpushed: 0, ignored: false },
      ],
      archive: () => "x", removeWorktree: (w) => { removed.push(w.path); },
      processesUnder: () => [], stop: () => true,
      unreadMail: () => [], forwardMail: () => 0, runtimeOf: () => "eln", requestReset: () => true, listDir: () => [], record: () => undefined,
    });
    expect(report.othersHeld).toEqual(["CELL-D"]);
    expect(removed).toEqual(["/sim/seats/ZZ-H-07/wt-a"]);
  });
});

describe("HAND-RELEASE-BLOCK-RESUME ②", () => {
  test("an open block on the released cell closes closed-unanswered; a park row is never resumed", () => {
    const p = parseHandReleasePolicy(POLICY_TEXT);
    const resumed: string[] = []; let parkSeen = 0;
    const depsOf = (openBlock: NonNullable<HandReleaseDeps["openBlock"]>): HandReleaseDeps => ({
      now: () => new Date("2026-11-29T03:10:00Z"), claim: () => null, heldCells: () => [], clearWriter: () => "missing", returnOwner: () => "missing", coordinatorOf: () => "CO-A",
      seatDir: () => "/sim/seats/ZZ-H-07", worktrees: () => [], archive: () => "x", removeWorktree: () => undefined, processesUnder: () => [], stop: () => true,
      unreadMail: () => [], forwardMail: () => 0, runtimeOf: () => "eln", requestReset: () => true, listDir: () => [], record: () => undefined,
      openBlock,
      resumeBlock: (block, actor, reason) => { if (block.park) { parkSeen += 1; return true; } resumed.push(`${block.cell} ${actor} ${reason}`); return true; },
    });
    const report = releaseHand({ seat: "ZZ-H-07", cell: "CELL-A", event: "released" }, p, depsOf(() => ({ version: "0.4.3", cell: "CELL-A", by: "ZZ-H-07", on: "TRAIN-MANAGER", at: "2026-11-28T00:00:00Z" })));
    expect(resumed).toEqual(["CELL-A ZZ-H-07 hand-release: ZZ-H-07 returned CELL-A while the block stayed open"]);
    expect(report.blocksResumed).toEqual([{ cell: "CELL-A", version: "0.4.3", on: "TRAIN-MANAGER" }]);
    expect(report.status).toBe("done");
    const report2 = releaseHand({ seat: "ZZ-H-07", cell: "CELL-A", event: "released" }, p, depsOf(() => ({ version: "0.4.3", cell: "CELL-A", by: "ZZ-H-07", on: "TRAIN-MANAGER", at: "2026-11-28T00:00:00Z", park: true })));
    expect(parkSeen).toBe(0);
    expect(report2.blocksResumed).toBeUndefined();
    expect(report2.status).toBe("done");

    const resumedBeforeBlocked = resumed.length;
    const report3 = releaseHand({ seat: "ZZ-H-07", cell: "CELL-A", event: "blocked" }, p,
      depsOf(() => ({ version: "0.4.3", cell: "CELL-A", by: "ZZ-H-07", on: "TRAIN-MANAGER", at: "2026-11-28T00:00:00Z" })));
    expect(resumed).toHaveLength(resumedBeforeBlocked);
    expect(report3.blocksResumed).toBeUndefined();
    expect(report3.status).toBe("done");
  });
});

describe('a hand still holding another cell', () => {
  test('keeps the other cell\'s trees, processes, and session', () => {
    const p = parseHandReleasePolicy(POLICY_TEXT);
    let resetRequests = 0;
    const removed: string[] = []; const asked: string[][] = [];
    const report = releaseHand({ seat: 'ZZ-H-07', cell: 'CELL-A', event: 'released' }, p, {
      now: () => new Date('2026-11-29T03:10:00Z'), claim: () => null, heldCells: () => ['CELL-C'], clearWriter: () => 'missing', returnOwner: () => 'missing', coordinatorOf: () => 'CO-A',
      seatDir: () => '/sim/seats/ZZ-H-07',
      worktrees: () => [
        { path: '/sim/seats/ZZ-H-07/wt-a', branch: 'feat/cell-a-fix', head: 'a1', dirty: false, unpushed: 0, ignored: false },
        { path: '/sim/seats/ZZ-H-07/wt-c', branch: 'feat/cell-c-fix', head: 'c1', dirty: false, unpushed: 0, ignored: false },
      ],
      archive: () => 'x', removeWorktree: (w) => { removed.push(w.path); },
      processesUnder: (r) => { asked.push([...r]); return [{ pid: 4242, cwd: '/sim/seats/ZZ-H-07/wt-c/src' }]; }, stop: () => true,
      unreadMail: () => [], forwardMail: () => 0, runtimeOf: () => 'eln', requestReset: () => { resetRequests++; return true; }, listDir: () => [], record: () => undefined,
    });
    expect(report.othersHeld).toEqual(['CELL-C']);
    expect(removed).toEqual(['/sim/seats/ZZ-H-07/wt-a']);
    expect(asked).toEqual([['/sim/seats/ZZ-H-07/wt-a']]);
    expect(report.stopped).toEqual([]);
    expect(report.reset).toBeUndefined();
    expect(resetRequests).toBe(0);
  });
});

describe('deletion boundary: replacement after discovery', () => {
  test('refuses a replaced hand folder without deleting the outside tree', () => {
    const root = mkdtempSync(join(tmpdir(), 'hand-release-race-hand-')); roots.push(root);
    const repo = join(root, 'repo'); spawnSync('git', ['init', '-q', '-b', 'main', repo], { env: ENV });
    writeFileSync(join(repo, 'a.txt'), 'base'); g(repo, 'add', '-A'); g(repo, 'commit', '-q', '-m', 'base');
    const seats = join(root, 'seats'); const hand = join(seats, 'ZZ-H-07'); mkdirSync(hand, { recursive: true });
    const wt = join(hand, 'wt'); g(repo, 'worktree', 'add', '-q', '-b', 'race-hand', wt, 'main');
    const found = findWorktrees(hand, 4, seats); expect(found).toHaveLength(1);
    const outside = join(root, 'outside'); mkdirSync(join(outside, 'wt'), { recursive: true });
    writeFileSync(join(outside, 'wt', 'sentinel'), 'keep');
    renameSync(hand, join(seats, 'old-hand')); symlinkSync(outside, hand);
    expect(() => removeLinkedWorktree(found[0]!)).toThrow();
    expect(readFileSync(join(outside, 'wt', 'sentinel'), 'utf8')).toBe('keep');
    expect(existsSync(join(seats, 'old-hand', 'wt', 'a.txt'))).toBe(true);
  });
  test('refuses a replaced real worktree at the same pathname', () => {
    const root = mkdtempSync(join(tmpdir(), 'hand-release-race-tree-')); roots.push(root);
    const repo = join(root, 'repo'); spawnSync('git', ['init', '-q', '-b', 'main', repo], { env: ENV });
    writeFileSync(join(repo, 'a.txt'), 'base'); g(repo, 'add', '-A'); g(repo, 'commit', '-q', '-m', 'base');
    const seats = join(root, 'seats'); const hand = join(seats, 'ZZ-H-07'); mkdirSync(hand, { recursive: true });
    const wt = join(hand, 'wt'); g(repo, 'worktree', 'add', '-q', '-b', 'race-tree', wt, 'main');
    const found = findWorktrees(hand, 4, seats); expect(found).toHaveLength(1);
    renameSync(wt, join(hand, 'old-wt')); mkdirSync(wt); writeFileSync(join(wt, 'sentinel'), 'keep');
    writeFileSync(join(wt, '.git'), readFileSync(join(hand, 'old-wt', '.git')));
    expect(() => removeLinkedWorktree(found[0]!)).toThrow('identity changed');
    expect(readFileSync(join(wt, 'sentinel'), 'utf8')).toBe('keep');
    expect(existsSync(join(hand, 'old-wt', 'a.txt'))).toBe(true);
  });
});

describe('⑦ first-turn readback after the return (reuses the #40819 readback)', () => {
  const ledgerText = [
    JSON.stringify({ seat: 'ZZ-H-07', at: '2026-11-29T03:05:00Z', outcome: 'claimed' }),
    JSON.stringify({ seat: 'ZZ-H-08', at: '2026-11-29T03:20:00Z', outcome: 'claimed' }),
  ].join('\n');
  const ft = (l: { host: string; at: string }) => firstTurnIn(ledgerText, l);
  test('a pull after the return = ok', () => {
    expect(readbackAfterRelease({ seat: 'zz-h-08', releasedAt: '2026-11-29T03:10:00Z', now: new Date('2026-11-29T03:30:00Z'), readbackMin: 10 }, ft)).toBe('ok');
  });
  test('only a pull before the return: wait inside the window, quarantine after it', () => {
    expect(readbackAfterRelease({ seat: 'ZZ-H-07', releasedAt: '2026-11-29T03:10:00Z', now: new Date('2026-11-29T03:15:00Z'), readbackMin: 10 }, ft)).toBe('wait');
    expect(readbackAfterRelease({ seat: 'ZZ-H-07', releasedAt: '2026-11-29T03:10:00Z', now: new Date('2026-11-29T03:21:00Z'), readbackMin: 10 }, ft)).toBe('quarantine');
  });
  test('an unreadable ledger never quarantines', () => {
    expect(readbackAfterRelease({ seat: 'ZZ-H-07', releasedAt: '2026-11-29T03:10:00Z', now: new Date('2026-11-29T04:00:00Z'), readbackMin: 10 }, () => undefined)).toBe('unknown');
  });
});

describe("LAND-REPAIR-43630 working board and writer lease", () => {
  const POLICY = parseHandReleasePolicy(POLICY_TEXT);
  type Item = { id: string; status: string; owner?: string; writer?: { seat: string } };
  // two boards: the ritual is called for 0.4.2 (CELL-A) while the hand also holds CELL-B on the working board 0.4.4
  const boardsOf = (): Map<string, Item[]> => new Map([
    ['0.4.2', [{ id: 'CELL-A', status: 'yellow', owner: 'CO-A', writer: { seat: 'ZZ-H-07' } }]],
    ['0.4.4', [{ id: 'CELL-B', status: 'yellow', owner: 'CO-B', writer: { seat: 'ZZ-H-07' } }]],
  ]);
  const ritual = (working: () => string) => {
    const store = boardsOf(); const resets: string[] = [];
    // the live ritual's own wiring (liveHandReleaseDeps uses releaseBoardWiring as is) over two synthetic boards
    const { boards, heldCells } = releaseBoardWiring({ calledFor: '0.4.2', liveWorking: working, scheduled: () => [], isBoard: () => true,
      canon: (x) => x.trim().toUpperCase(), items: (v) => store.get(v) ?? [] });
    const deps = {
      now: () => new Date('2026-12-18T14:00:00Z'),
      claim: (c: string) => { for (const v of boards) { const i = store.get(v)?.find((x) => x.id === c); if (i) return { cell: c, status: i.status, owner: i.owner ?? null, writer: i.writer?.seat ?? null }; } return null; },
      heldCells,
      clearWriter: () => 'swapped' as const,
      returnOwner: () => 'swapped' as const,
      coordinatorOf: () => 'CO-A',
      seatDir: () => { throw new Error('no seat dir in this scene'); },
      worktrees: () => [], archive: () => { throw new Error('no archive'); }, removeWorktree: () => undefined,
      processesUnder: () => [], stop: () => true, unreadMail: () => [], forwardMail: () => 0,
      runtimeOf: () => 'codex', requestReset: (s: string, how: string) => { resets.push(`${s} ${how}`); return true; },
      listDir: () => [], record: () => undefined,
    } as unknown as HandReleaseDeps;
    return { report: releaseHand({ seat: 'ZZ-H-07', cell: 'CELL-A', event: 'released' }, POLICY, deps), resets, boards };
  };

  test("a call for 0.4.2 reads the working 0.4.4 board: CELL-B protects the session, no reset", () => {
    const { report, resets, boards } = ritual(() => '0.4.4');
    expect(boards).toEqual(['0.4.2', '0.4.4']);
    expect(report.othersHeld).toEqual(['CELL-B']);
    expect(report.reset).toBeUndefined();
    expect(resets).toEqual([]);
  });

  test("an unreadable working version fails closed: other WIP unknown, no reset (never the called-for board in disguise)", () => {
    const { report, resets, boards } = ritual(() => { throw new Error('board down'); });
    expect(boards).toEqual(['0.4.2']);
    expect(report.othersHeld).toEqual([WORKING_BOARD_UNKNOWN]);
    expect(report.reset).toBeUndefined();
    expect(resets).toEqual([]);
    expect(releaseWorkingVersion(() => '  ')).toBeUndefined();
  });

  test("CAS first: a lost or throwing CAS leaves the lease open", () => {
    let leaseOpen = true;
    const close = (): void => { leaseOpen = false; };
    const claim = { cell: 'C', status: 'yellow', owner: 'TC', writer: 'ZZ-H-07' };
    expect(clearWriterWithLease(claim, close, () => 'lost', () => undefined)).toBe('lost');
    expect(leaseOpen).toBe(true);
    expect(() => clearWriterWithLease(claim, close, () => { throw new Error('CAS EIO'); }, () => undefined)).toThrow('CAS EIO');
    expect(leaseOpen).toBe(true);
  });

  test("a lease close failure after the CAS restores the writer, and the retry converges", () => {
    let writer: string | null = 'ZZ-H-07'; let leaseOpen = true; let failLease = true;
    const claim = () => ({ cell: 'C', status: 'yellow', owner: 'TC', writer });
    const close = (): void => { if (failLease) throw new Error('ledger EIO'); leaseOpen = false; };
    const cas = (): 'swapped' => { writer = null; return 'swapped'; };
    const restore = (w: string): void => { writer = w; };
    expect(() => clearWriterWithLease(claim(), close, cas, restore)).toThrow('writer restored for retry');
    expect(writer).toBe('ZZ-H-07');
    expect(leaseOpen).toBe(true);
    failLease = false;
    expect(clearWriterWithLease(claim(), close, cas, restore)).toBe('swapped');
    expect(writer).toBeNull();
    expect(leaseOpen).toBe(false);
  });

  test("failed restoration reports both errors without retrying an ambiguous close", () => {
    let calls = 0;
    const claim = { cell: 'C', status: 'yellow', owner: 'TC', writer: 'ZZ-H-07' };
    expect(() => clearWriterWithLease(claim, () => { calls++; throw new Error('ledger EIO'); },
      () => 'swapped', () => { throw new Error('restore lost'); })).toThrow(
      'lease close failed (ledger EIO), writer restore failed (restore lost); reconciliation required',
    );
    expect(calls).toBe(1);
  });

});

test('ambiguous restore failure never closes a restored writer lease', () => {
  let writer: string | null = 'ZZ-H-07';
  let open = true; let calls = 0;
  expect(() => clearWriterWithLease(
    { cell: 'C', status: 'yellow', owner: 'TC', writer },
    () => { if (++calls === 1) throw new Error('close EIO'); open = false; },
    () => { writer = null; return 'swapped'; },
    () => { writer = 'ZZ-H-07'; throw new Error('restore acknowledgement lost'); },
  )).toThrow();
  expect([writer, open, calls]).toEqual(['ZZ-H-07', true, 1]);
});
