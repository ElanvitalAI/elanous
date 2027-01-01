// HAND-WORKTREE-AGE-HYGIENE (0.4.6 P0 · 대표 12-05 08:09) — the host pass over hand trees, its pressure mode and the disk hold.
// Scenes run on a real hand root in a temp dir with real git (worktrees made by `git worktree add`) — expectations are literals.
import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  cachePathUnderHome, diskHoldStep, handDiskRow, handWtAgeReceiptLogPath, handWtAgeReceiptPath, handWtCutoffMs, handWtMode,
  liveHandWtAgeDeps, loadHandWtAgePolicy, parseHandWtAgePolicy, isOrphanTree, planHandTrees, readHandWtAgeReceiptLog,
  runHandWtAge, salvageOrphan, writeHandWtAgeReceipt, type HandWtAgeAnswer, type HandWtAgeDeps, type HandWtAgeReceipt,
} from './hand-wt-age.js';
import { openMsgStoreReadOnly } from '../../msg/msg-store.js';
import { DEFAULT_MACROPHAGE_HYGIENE_POLICY_PATH } from './hygiene.js';

const temps: string[] = [];
afterEach(() => { while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true }); });
const tmp = (p: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), p))); temps.push(d); return d; };
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

const NOW = new Date('2026-12-05T08:30:00.000Z');
const P = loadHandWtAgePolicy();

/** Set every mtime under `dir` (and `dir`) to `at`. */
function age(dir: string, at: Date): void {
  for (const n of readdirSync(dir)) { const f = join(dir, n); if (statSync(f, { throwIfNoEntry: false })?.isDirectory() && n !== '.git') age(f, at); else utimesSync(f, at, at); }
  utimesSync(dir, at, at);
}

/** A hand root with one repo and linked hand worktrees under <root>/<SEAT>/worktrees/<name>. */
function handRoot(): { root: string; repo: string; tree(seat: string, name: string): string } {
  const base = tmp('hand-wt-age-');
  const repo = join(base, 'repo'); mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main'); git(repo, 'config', 'user.email', 't@t'); git(repo, 'config', 'user.name', 't');
  writeFileSync(join(repo, 'a.txt'), 'one\n'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'one');
  git(repo, 'clone', '-q', '--bare', repo, join(base, 'origin.git')); git(repo, 'remote', 'add', 'origin', join(base, 'origin.git'));
  const root = join(base, 'hands'); mkdirSync(root);
  return { root, repo, tree: (seat, name) => { const t = join(root, seat, 'worktrees', name); mkdirSync(join(root, seat, 'worktrees'), { recursive: true }); git(repo, 'worktree', 'add', '-q', '-b', `b-${name}`, t); return t; } };
}

const deps = (o: { freeMb: number[]; busy?: string[]; busyThrows?: boolean }): HandWtAgeDeps => {
  let i = 0;
  return { ...liveHandWtAgeDeps, now: () => NOW, freeMb: () => o.freeMb[Math.min(Math.floor(i++ / 7), o.freeMb.length - 1)]!,
    busyPaths: () => { if (o.busyThrows) throw new Error('cannot inspect /proc/77/cwd'); return o.busy ?? []; } };
};

describe('HAND-WORKTREE-AGE-HYGIENE — policy (graphs/policies/macrophage-hygiene.yaml hand_wt_age)', () => {
  test('the shipped values: 2 days · pressure under 20480MB = 12 h ⊕ three build caches · held under 20480MB, released at 30720MB', () => {
    expect(P.maxAgeDays).toBe(2);
    expect(P.pressure).toEqual({ freeMbBelow: 20480, maxAgeHours: 12, fleetBatchRoot: '~/fleet-work', fleetBatchMaxAgeHours: 0, caches: ['~/.cache/elanous-tsc-dts', '~/.cache/res-pregate-bun-cache', '~/.bun/install/cache'] });
    expect(P.hold).toEqual({ freeMbBelow: 20480, releaseFreeMbAtLeast: 30720 });
    expect(P.salvageDir).toBe('_salvage');
    expect(P.treeDirs).toEqual(['worktrees', 'work']);
  });

  test('a cache outside the home, a parent hop and a release below the hold are refused', () => {
    // the shipped policy with one value swapped (no second copy of the numbers in this file)
    const shipped = readFileSync(DEFAULT_MACROPHAGE_HYGIENE_POLICY_PATH, 'utf8');
    const y = (caches: string, holdBelowRelease = false) => {
      const t = shipped.replace("caches: ['~/.cache/elanous-tsc-dts', '~/.cache/res-pregate-bun-cache', '~/.bun/install/cache']", `caches: ${caches}`);
      return holdBelowRelease ? t.replace('release_free_mb_at_least: 30720', 'release_free_mb_at_least: 1') : t;
    };
    expect(() => parseHandWtAgePolicy(y("['/var/cache/x']"))).toThrow('pressure.caches entry "/var/cache/x" must be a folder under ~/');
    expect(() => parseHandWtAgePolicy(y("['~/../etc']"))).toThrow('pressure.caches entry "~/../etc" must be a folder under ~/');
    expect(() => parseHandWtAgePolicy(y("['~/.cache/x']", true))).toThrow('hold.release_free_mb_at_least must be ≥ hold.free_mb_below');
    expect(parseHandWtAgePolicy(y("['~/.cache/x']")).pressure.caches).toEqual(['~/.cache/x']);
    expect(cachePathUnderHome('~/.cache/x', '/home/u')).toBe('/home/u/.cache/x');
    expect(cachePathUnderHome('/etc', '/home/u')).toBe(null);
  });
});

describe('HAND-WORKTREE-AGE-HYGIENE — pure rules', () => {
  test('mode and cutoff: 116MB free = pressure (12 h) · 50000MB = normal (2 days) · unknown = normal', () => {
    expect(handWtMode(116, P)).toBe('pressure');
    expect(handWtMode(50000, P)).toBe('normal');
    expect(handWtMode(null, P)).toBe('normal');
    expect(new Date(handWtCutoffMs(NOW.getTime(), 'normal', P)).toISOString()).toBe('2026-12-03T08:30:00.000Z');
    expect(new Date(handWtCutoffMs(NOW.getTime(), 'pressure', P)).toISOString()).toBe('2026-12-04T20:30:00.000Z');
  });

  test('plan: busy · recent · unreadable stay · old clean = remove · old dirty = salvage-remove', () => {
    expect(planHandTrees([
      { path: '/h/A/worktrees/busy', recent: false, busy: true, dirty: false },
      { path: '/h/A/worktrees/new', recent: true, busy: false, dirty: false },
      { path: '/h/A/worktrees/gone', recent: null, busy: false, dirty: false },
      { path: '/h/A/worktrees/old', recent: false, busy: false, dirty: false },
      { path: '/h/A/worktrees/wip', recent: false, busy: false, dirty: true },
      { path: '/h/A/worktrees/nogit', recent: false, busy: false, dirty: null },
    ], P)).toEqual([
      { path: '/h/A/worktrees/busy', verdict: 'keep', why: 'busy' },
      { path: '/h/A/worktrees/new', verdict: 'keep', why: 'recent' },
      { path: '/h/A/worktrees/gone', verdict: 'keep', why: 'mtime-unreadable' },
      { path: '/h/A/worktrees/old', verdict: 'remove' },
      { path: '/h/A/worktrees/wip', verdict: 'salvage-remove' },
      { path: '/h/A/worktrees/nogit', verdict: 'keep', why: 'git-unreadable' },
    ]);
  });

  test('hold: only after a pass · kept while under 30720MB · released at 30720MB · unknown free space changes nothing', () => {
    const at = '2026-12-05T08:30:00.000Z';
    expect(diskHoldStep(null, 116, false, P, at)).toEqual({ hold: null, change: 'none' });
    const held = diskHoldStep(null, 116, true, P, at);
    expect(held).toEqual({ hold: { since: at, freeMb: 116, why: 'free 116MB < 20480MB after the hand worktree pass' }, change: 'held' });
    expect(diskHoldStep(held.hold, 25000, true, P, at)).toEqual({ hold: { since: at, freeMb: 25000, why: 'free 116MB < 20480MB after the hand worktree pass' }, change: 'kept' });
    expect(diskHoldStep(held.hold, 30720, true, P, at)).toEqual({ hold: null, change: 'released' });
    expect(diskHoldStep(held.hold, null, true, P, at)).toEqual({ hold: held.hold, change: 'kept' });
    expect(diskHoldStep(null, 50000, true, P, at)).toEqual({ hold: null, change: 'none' });
  });
});

describe('HAND-WORKTREE-AGE-HYGIENE — scenes on a real hand root (real git)', () => {
  test('minih overnight, normal mode: an old clean tree goes · an old dirty one leaves its patch (untracked file too) then goes · a recent and a busy one stay', () => {
    const h = handRoot();
    const old = h.tree('HAND-1', 'old-clean');
    const wip = h.tree('HAND-1', 'old-dirty'); writeFileSync(join(wip, 'a.txt'), 'changed\n'); writeFileSync(join(wip, 'new-file.ts'), 'export const x = 1;\n');
    const fresh = h.tree('HAND-2', 'recent');
    const busy = h.tree('HAND-2', 'busy');
    for (const t of [old, wip, busy]) age(t, new Date('2026-12-01T00:00:00.000Z'));
    age(fresh, new Date('2026-12-05T08:00:00.000Z'));
    const r: HandWtAgeReceipt = runHandWtAge({ root: h.root, apply: true, policy: P }, deps({ freeMb: [50000, 51200], busy: [`bun run test --cwd ${busy}`] }));
    expect(r.mode).toBe('normal');
    expect(r.trees).toBe(4);
    expect(r.removed).toEqual([old, wip]);
    expect(r.salvaged).toEqual([wip]);
    expect(r.kept).toEqual({ busy: 1, recent: 1 });
    expect(r.freedBytes).toBe(1200 * 1024 * 1024);
    expect(r.caches).toEqual([]);
    expect(existsSync(old)).toBe(false); expect(existsSync(wip)).toBe(false); expect(existsSync(fresh)).toBe(true); expect(existsSync(busy)).toBe(true);
    const sv = join(h.root, '_salvage', '20261205');
    expect(readdirSync(sv).sort()).toEqual(['HAND-1__worktrees__old-dirty.head', 'HAND-1__worktrees__old-dirty.patch', 'HAND-1__worktrees__old-dirty.status']);
    const patch = readFileSync(join(sv, 'HAND-1__worktrees__old-dirty.patch'), 'utf8');
    expect(patch).toContain('+changed');
    expect(patch).toContain('+export const x = 1;');
    expect(readFileSync(join(sv, 'HAND-1__worktrees__old-dirty.head'), 'utf8').split(' ')[0]).toBe('b-old-dirty');
    // the shared repo forgot the removed worktrees (prune) · their branches stay
    expect(git(h.repo, 'worktree', 'list').split('\n').filter(Boolean)).toHaveLength(3);
    expect(git(h.repo, 'branch', '--list', 'b-old-dirty').trim()).toBe('b-old-dirty');
  });

  test('a new file the patch cannot hold keeps its tree: git add fails · a repository sits inside · the patch comes out without the file', () => {
    const h = handRoot();
    const wip = h.tree('HAND-1', 'new-work'); writeFileSync(join(wip, 'new-file.ts'), 'export const x = 1;\n');
    const nested = h.tree('HAND-1', 'nested'); git(nested, 'init', '-q', 'inner'); writeFileSync(join(nested, 'inner', 'lost.ts'), 'lost\n');
    for (const t of [wip, nested]) age(t, new Date('2026-12-01T00:00:00.000Z'));
    const base = deps({ freeMb: [50000] });
    const failAdd: HandWtAgeDeps = { ...base, git: (a, cwd, ms, env) => a.includes('add') ? { status: 128, stdout: '' } : base.git(a, cwd, ms, env) };
    const r = runHandWtAge({ root: h.root, apply: true, policy: P }, failAdd);
    expect(r.removed).toEqual([]);
    expect(r.kept).toEqual({ 'salvage-new-files-failed': 1, 'salvage-nested-repository': 1 });
    // git said yes and added nothing: the old code removed the tree here
    const silentAdd: HandWtAgeDeps = { ...base, git: (a, cwd, ms, env) => a.includes('add') ? { status: 0, stdout: '' } : base.git(a, cwd, ms, env) };
    expect(runHandWtAge({ root: h.root, apply: true, policy: P }, silentAdd).kept).toEqual({ 'salvage-files-missing': 1, 'salvage-nested-repository': 1 });
    expect(readFileSync(join(wip, 'new-file.ts'), 'utf8')).toBe('export const x = 1;\n');
    expect(readFileSync(join(nested, 'inner', 'lost.ts'), 'utf8')).toBe('lost\n');
  });

  test('a repository recorded inside a tree keeps it, whether git calls the outside clean or changed; an empty one does not', () => {
    const h = handRoot();
    const link = (t: string) => { git(t, 'init', '-q', 'inner'); const inner = join(t, 'inner'); writeFileSync(join(inner, 'a'), 'a\n'); git(inner, 'add', 'a');
      git(inner, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'inner'); git(t, 'add', 'inner'); git(t, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'link'); return inner; };
    // clean outside: the only copy of the work is on another branch of the inner repository
    const clean = h.tree('HAND-1', 'clean'); const a = link(clean);
    git(a, 'checkout', '-q', '-b', 'side'); writeFileSync(join(a, 'only'), 'here\n'); git(a, 'add', 'only');
    git(a, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'only'); git(a, 'checkout', '-q', '-');
    expect(git(clean, 'status', '--porcelain')).toBe('');
    // changed outside, and a new file inside
    const changed = h.tree('HAND-1', 'changed'); const b = link(changed); writeFileSync(join(b, 'lost.ts'), 'lost\n'); writeFileSync(join(changed, 'a.txt'), 'changed\n');
    const empty = h.tree('HAND-1', 'empty'); const c = link(empty); rmSync(c, { recursive: true }); mkdirSync(c);
    for (const t of [clean, changed, empty]) age(t, new Date('2026-12-01T00:00:00.000Z'));
    const r = runHandWtAge({ root: h.root, apply: true, policy: P }, deps({ freeMb: [50000] }));
    expect(r.kept['nested-repository']).toBe(2);
    expect(r.removed).not.toContain(clean); expect(r.removed).not.toContain(changed);
    expect(readFileSync(join(b, 'lost.ts'), 'utf8')).toBe('lost\n');
    expect(git(a, 'rev-parse', '--verify', 'side').trim()).not.toBe('');
  });

  test('the saved patch is git’s own even with an external diff set, and a patch without the content keeps the tree', () => {
    const h = handRoot();
    const wip = h.tree('HAND-1', 'ext'); writeFileSync(join(wip, 'new-file.ts'), 'export const x = 1;\n'); writeFileSync(join(wip, 'blob.bin'), Buffer.from([0, 1, 2, 255]));
    git(wip, 'config', 'diff.external', 'true');   // prints nothing for any file
    age(wip, new Date('2026-12-01T00:00:00.000Z'));
    const base = deps({ freeMb: [50000] });
    const cut: HandWtAgeDeps = { ...base, git: (a, cwd, ms, env) => { const r = base.git(a, cwd, ms, env); const out = a.find(x => x.startsWith('--output='))?.slice(9); if (a[0] === 'diff' && a.includes('--binary') && out) writeFileSync(out, readFileSync(out, 'utf8').replace('+export const x = 1;', '+export const x = 2;')); return r; } };
    expect(runHandWtAge({ root: h.root, apply: true, policy: P }, cut).kept).toEqual({ 'salvage-patch-unproven': 1 });
    expect(existsSync(join(wip, 'new-file.ts'))).toBe(true);
    const r = runHandWtAge({ root: h.root, apply: true, policy: P }, deps({ freeMb: [50000] }));
    expect(r.salvaged).toEqual([wip]);
    // the patch alone brings the files back
    const back = tmp('hand-wt-back-'); git(back, 'clone', '-q', h.repo, 'r'); const clone = join(back, 'r');
    git(clone, 'apply', join(h.root, '_salvage', '20261205', 'HAND-1__worktrees__ext.patch'));
    expect(readFileSync(join(clone, 'new-file.ts'), 'utf8')).toBe('export const x = 1;\n');
    expect([...readFileSync(join(clone, 'blob.bin'))]).toEqual([0, 1, 2, 255]);
  });

  test('an archive already saved under the same name and day is never replaced or removed, whether the new patch is proved or not', () => {
    const h = handRoot();
    const wip = h.tree('HAND-1', 'again'); writeFileSync(join(wip, 'new-file.ts'), 'export const x = 1;\n');
    age(wip, new Date('2026-12-01T00:00:00.000Z'));
    const sv = join(h.root, '_salvage', '20261205'), name = 'HAND-1__worktrees__again'; mkdirSync(sv, { recursive: true });
    const earlier = ['patch', 'status', 'head'].map(x => [join(sv, `${name}.${x}`), `earlier ${x}\n`] as const);
    for (const [f, text] of earlier) writeFileSync(f, text);
    const kept = () => earlier.map(([f]) => readFileSync(f, 'utf8'));
    const base = deps({ freeMb: [50000] });
    // the proof fails: the folder stays, and so does the earlier archive, with nothing half-written beside it
    const cut: HandWtAgeDeps = { ...base, git: (a, cwd, ms, env) => a[0] === 'apply' && a.includes('--check') ? { status: 1, stdout: '' } : base.git(a, cwd, ms, env) };
    expect(runHandWtAge({ root: h.root, apply: true, policy: P }, cut).kept).toEqual({ 'salvage-patch-unproven': 1 });
    expect(existsSync(join(wip, 'new-file.ts'))).toBe(true);
    expect(kept()).toEqual(earlier.map(([, text]) => text)); expect(readdirSync(sv)).toHaveLength(3);
    // the proof holds: the new archive takes the next free name
    expect(runHandWtAge({ root: h.root, apply: true, policy: P }, deps({ freeMb: [50000] })).salvaged).toEqual([wip]);
    expect(kept()).toEqual(earlier.map(([, text]) => text));
    expect(readFileSync(join(sv, `${name}.2.patch`), 'utf8')).toContain('+export const x = 1;');
    expect(readdirSync(sv).sort()).toEqual([`${name}.2.head`, `${name}.2.patch`, `${name}.2.status`, `${name}.head`, `${name}.patch`, `${name}.status`]);
  });

  test('disk pressure (116MB free): a 13-hour-old tree goes too and the build caches are pruned — a personal app cache stays', () => {
    const h = handRoot();
    const t = h.tree('HAND-3', 'half-day'); age(t, new Date('2026-12-04T19:30:00.000Z'));
    const home = tmp('hand-wt-home-');
    for (const c of ['.cache/elanous-tsc-dts/sha1', '.cache/res-pregate-bun-cache/x', '.bun/install/cache/pkg', '.cache/google-chrome/Default']) mkdirSync(join(home, c), { recursive: true });
    const r = runHandWtAge({ root: h.root, apply: true, policy: P, homeDir: home }, deps({ freeMb: [116, 9000] }));
    expect(r.mode).toBe('pressure');
    expect(r.removed).toEqual([t]);
    expect(r.caches).toEqual([join(home, '.cache/elanous-tsc-dts'), join(home, '.cache/res-pregate-bun-cache'), join(home, '.bun/install/cache')]);
    expect(existsSync(join(home, '.cache/google-chrome/Default'))).toBe(true);
    expect(r.freeMbAfter).toBe(9000);
    expect(r.freedBytes).toBe((9000 - 116) * 1024 * 1024);
  });

  test('pressure reaps only old finished fc-* fleet batches and preserves their receipts', () => {
    const h = handRoot();
    const home = tmp('fleet-work-home-');
    const fleet = join(home, 'fleet-work');
    for (const name of ['fc-finished', 'fc-running', 'fc-recent', 'not-fleet']) {
      mkdirSync(join(fleet, name), { recursive: true });
      writeFileSync(join(fleet, name, 'goals.json'), '{}');
      writeFileSync(join(fleet, name, 'large-artifact'), 'large');
      if (name !== 'fc-running') writeFileSync(join(fleet, name, 'batch.rc'), '0\n');
      age(join(fleet, name), name === 'fc-recent' ? new Date('2026-12-05T08:20:00.000Z') : new Date('2026-12-01T00:00:00.000Z'));
    }
    const r = runHandWtAge({ root: h.root, apply: true, policy: P, homeDir: home }, deps({ freeMb: [705, 705, 705, 24000] }));
    expect([...r.removed].sort()).toEqual([join(fleet, 'fc-finished'), join(fleet, 'fc-recent')].sort());
    expect(existsSync(join(fleet, 'fc-finished'))).toBe(false);
    for (const name of ['fc-running', 'not-fleet']) expect(existsSync(join(fleet, name))).toBe(true);
    const saved = join(h.root, '_salvage', '20261205');
    expect(readFileSync(join(saved, 'fleet__fc-finished.goals.json'), 'utf8')).toBe('{}');
    expect(readFileSync(join(saved, 'fleet__fc-finished.batch.rc'), 'utf8')).toBe('0\n');
  });

  test('pressure reaps a newly completed fc batch while a running batch stays pinned', () => {
    const h = handRoot();
    const home = tmp('fleet-work-fresh-');
    const fleet = join(home, 'fleet-work');
    for (const name of ['fc-done', 'fc-live']) {
      mkdirSync(join(fleet, name), { recursive: true });
      writeFileSync(join(fleet, name, 'goals.json'), '{}');
      writeFileSync(join(fleet, name, 'large-artifact'), 'large');
    }
    writeFileSync(join(fleet, 'fc-done', 'batch.rc'), '0\n');
    age(join(fleet, 'fc-done'), new Date('2026-12-05T08:20:00.000Z'));
    const r = runHandWtAge({ root: h.root, apply: true, policy: P, homeDir: home }, deps({ freeMb: [705, 705, 705, 24000] }));
    expect(r.removed).toContain(join(fleet, 'fc-done'));
    expect(existsSync(join(fleet, 'fc-live'))).toBe(true);
  });

  test('the same 13-hour-old tree stays in normal mode · a dry run removes nothing', () => {
    const h = handRoot();
    const t = h.tree('HAND-3', 'half-day'); age(t, new Date('2026-12-04T19:30:00.000Z'));
    expect(runHandWtAge({ root: h.root, apply: true, policy: P }, deps({ freeMb: [50000] })).kept).toEqual({ recent: 1 });
    const old = h.tree('HAND-4', 'old'); age(old, new Date('2026-12-01T00:00:00.000Z'));
    const dry = runHandWtAge({ root: h.root, apply: false, policy: P }, deps({ freeMb: [50000] }));
    expect(dry.removed).toEqual([old]); expect(dry.freedBytes).toBe(0); expect(existsSync(old)).toBe(true);
  });

  test('busy paths that cannot be read refuse the pass — nothing is removed (fail-closed)', () => {
    const h = handRoot();
    const old = h.tree('HAND-1', 'old'); age(old, new Date('2026-12-01T00:00:00.000Z'));
    const r = runHandWtAge({ root: h.root, apply: true, policy: P }, deps({ freeMb: [116], busyThrows: true }));
    expect(r.refused).toBe('busy paths unverified (cannot inspect /proc/77/cwd)');
    expect(r.removed).toEqual([]); expect(r.kept).toEqual({ 'busy-unverified': 1 }); expect(existsSync(old)).toBe(true);
  });
});

describe('HAND-WORKTREE-AGE-HYGIENE — the guardian row of one host', () => {
  const at = '2026-12-05T08:45:00.000Z';
  const last = (freeMbAfter: number): HandWtAgeReceipt => ({ schema: 'hand-wt-age-receipt/1', at: '2026-12-05T08:31:00.000Z', root: '/h', apply: true, mode: 'pressure', cutoff: 'x', freeMbBefore: 116,
    freeMbAfter, freedBytes: (freeMbAfter - 116) * 1024 * 1024, trees: 30, removed: ['a', 'b', 'c'], salvaged: ['b'], kept: {}, caches: [] });
  const ans = (freeMbNow: number | null, l: HandWtAgeReceipt | null): HandWtAgeAnswer => ({ schema: 'hand-wt-age-answer/1', root: '/h', freeMbNow, last: l, running: false, started: true });

  test('a pass that could not run is named beside the free space', () => {
    const row = handDiskRow('hq', ans(90000, { ...last(90000), removed: [], refused: 'busy paths unverified (no lsof)' }), null, P, at);
    expect(row.facts.why).toBe('the last clean-up could not run: busy paths unverified (no lsof) · free 90000MB');
  });

  test('still 9000MB after the pass → held · later 31000MB → released · an unreachable held host stays held', () => {
    const r1 = handDiskRow('minih', ans(9000, last(9000)), null, P, at);
    expect(r1.status).toBe('held'); expect(r1.change).toBe('held');
    expect(r1.facts).toEqual({ freeMbNow: 9000, freeMbAfter: 9000, freedBytes: 8884 * 1024 * 1024, removed: 3, salvaged: 1, mode: 'pressure', lastAt: '2026-12-05T08:31:00.000Z', started: true, why: 'free 9000MB < 20480MB after the hand worktree pass' });
    const r2 = handDiskRow('minih', ans(31000, last(31000)), r1.hold, P, at);
    expect([r2.status, r2.change, r2.hold]).toEqual(['released', 'released', null]);
    const r3 = handDiskRow('minih', { error: 'ssh: connect to host minih port 22: Operation timed out' }, r1.hold, P, at);
    expect([r3.status, r3.change]).toEqual(['held', 'kept']);
  });

  test('no pass yet (first answer) never holds — 116MB free reads «pressure» while the first pass runs', () => {
    const r = handDiskRow('minih', ans(116, null), null, P, at);
    expect([r.status, r.change, r.hold]).toEqual(['pressure', 'none', null]);
  });
});

describe('HAND-WT-ORPHAN-REAP (12-19 minim5: 20 orphan trees · ~25 GB kept as git-unreadable at 100 % disk)', () => {
  test('plan: an orphan where git cannot answer stays fail-closed (git-unreadable) alongside a non-orphan git-unreadable tree', () => {
    expect(planHandTrees([
      { path: '/h/A/work/orphan', recent: false, busy: false, dirty: null, orphan: true },
      { path: '/h/A/work/orphan-busy', recent: false, busy: true, dirty: null, orphan: true },
      { path: '/h/A/work/orphan-new', recent: true, busy: false, dirty: null, orphan: true },
      { path: '/h/A/work/nogit', recent: false, busy: false, dirty: null },
    ], P)).toEqual([
      { path: '/h/A/work/orphan', verdict: 'keep', why: 'git-unreadable' },
      { path: '/h/A/work/orphan-busy', verdict: 'keep', why: 'busy' },
      { path: '/h/A/work/orphan-new', verdict: 'keep', why: 'recent' },
      { path: '/h/A/work/nogit', verdict: 'keep', why: 'git-unreadable' },
    ]);
  });

  test('a real pass under pressure: the gitdir pruned under a tree → orphan is kept fail-closed in kept · a healthy old tree is still removed by git', () => {
    const h = handRoot();
    const orphan = h.tree('HAND-07', 'work-next-exclusions');
    writeFileSync(join(orphan, 'edited.ts'), 'export const x = 1;\n');
    mkdirSync(join(orphan, 'node_modules', 'big'), { recursive: true }); writeFileSync(join(orphan, 'node_modules', 'big', 'blob'), 'x'.repeat(4096));
    const healthy = h.tree('HAND-02', 'old');
    // the main repo lost the tree's registration (a prune elsewhere) — git can never read this tree again
    rmSync(join(h.repo, '.git', 'worktrees', 'work-next-exclusions'), { recursive: true, force: true });
    expect(isOrphanTree(orphan)).toBe(true); expect(isOrphanTree(healthy)).toBe(false);
    age(orphan, new Date('2026-12-01T00:00:00Z')); age(healthy, new Date('2026-12-01T00:00:00Z'));
    const r = runHandWtAge({ root: h.root, apply: true, homeDir: tmp('home-') }, deps({ freeMb: [111, 26000] })); // a temp home — pressure mode reclaims home caches
    expect(r.mode).toBe('pressure');
    expect(r.removed).toEqual([healthy]);
    expect(r.salvaged).toEqual([]);
    expect(r.kept['git-unreadable']).toBe(1);
    expect(existsSync(orphan)).toBe(true);
    expect(readFileSync(join(orphan, 'edited.ts'), 'utf8')).toBe('export const x = 1;\n');
  });

  test('salvage keeps only edits after the tree was made (node_modules · .git skipped) and refuses past salvage_max_mb', () => {
    const base = tmp('orphan-salvage-');
    const tree = join(base, 'hands', 'HAND-1', 'work', 't'); mkdirSync(tree, { recursive: true });
    writeFileSync(join(tree, '.git'), 'gitdir: /nonexistent/.git/worktrees/t\n');
    writeFileSync(join(tree, 'old.txt'), 'checkout'); utimesSync(join(tree, 'old.txt'), new Date('2026-12-01T00:00:00Z'), new Date('2026-12-01T00:00:00Z'));
    writeFileSync(join(tree, 'new.txt'), 'edit'); utimesSync(join(tree, 'new.txt'), new Date('2026-12-03T00:00:00Z'), new Date('2026-12-03T00:00:00Z'));
    mkdirSync(join(tree, 'node_modules')); writeFileSync(join(tree, 'node_modules', 'm'), 'dep');
    const born = Date.parse('2026-12-02T00:00:00Z');
    const dest = join(base, 'sal');
    expect(salvageOrphan(tree, join(base, 'hands'), dest, P, born)).toEqual({ ok: true, files: 1 });
    const out = join(dest, 'HAND-1__work__t.orphan');
    expect(readFileSync(join(out, 'new.txt'), 'utf8')).toBe('edit');
    expect(existsSync(join(out, 'old.txt'))).toBe(false); expect(existsSync(join(out, 'node_modules'))).toBe(false);
    expect(salvageOrphan(tree, join(base, 'hands'), join(base, 'sal2'), { ...P, salvageMaxMb: 0 }, born)).toEqual({ ok: false, why: 'orphan-salvage-too-large' });
  });

  test('«what we cannot read, we do not delete»: an unreadable folder refuses · a changed symlink is kept as a symlink · a user _manifest.txt survives · a folder the mtime walk skips (.cache) is still salvaged', () => {
    const base = tmp('orphan-closed-'); const hands = join(base, 'hands');
    const mk = (n: string) => { const t = join(hands, 'HAND-1', 'work', n); mkdirSync(t, { recursive: true }); writeFileSync(join(t, '.git'), 'gitdir: /nonexistent/x\n'); return t; };
    const born = Date.parse('2026-12-02T00:00:00Z'); const edit = new Date('2026-12-03T00:00:00Z');
    const t = mk('t');
    writeFileSync(join(t, '_manifest.txt'), 'user notes'); utimesSync(join(t, '_manifest.txt'), edit, edit);
    mkdirSync(join(t, '.cache')); writeFileSync(join(t, '.cache', 'work.txt'), 'kept'); utimesSync(join(t, '.cache', 'work.txt'), edit, edit);
    execFileSync('ln', ['-s', '../target/file', join(t, 'link')]); execFileSync('touch', ['-h', '-t', '202612030000', join(t, 'link')]);
    expect(salvageOrphan(t, hands, join(base, 'sal'), P, born)).toEqual({ ok: true, files: 3 });
    const out = join(base, 'sal', 'HAND-1__work__t.orphan');
    expect(readFileSync(join(out, '_manifest.txt'), 'utf8')).toBe('user notes');
    expect(readFileSync(join(out, '.cache', 'work.txt'), 'utf8')).toBe('kept');
    expect(execFileSync('readlink', [join(out, 'link')], { encoding: 'utf8' }).trim()).toBe('../target/file');
    expect(readFileSync(`${out}.manifest.txt`, 'utf8')).toContain('link -> ../target/file');
    // the same salvage again → refused (never overwrite a salvage)
    expect(salvageOrphan(t, hands, join(base, 'sal'), P, born)).toEqual({ ok: false, why: 'orphan-salvage-exists' });
    // an unreadable folder → refused (the tree is kept)
    const u = mk('u'); mkdirSync(join(u, 'locked')); writeFileSync(join(u, 'locked', 'f'), 'x'); execFileSync('chmod', ['000', join(u, 'locked')]);
    try { expect(salvageOrphan(u, hands, join(base, 'sal'), P, born)).toEqual({ ok: false, why: 'orphan-salvage-unreadable' }); }
    finally { execFileSync('chmod', ['755', join(u, 'locked')]); }
  });
});

describe('HAND-WT-ORPHAN-REAP r1c — real passes', () => {
  const orphanIn = (h: ReturnType<typeof handRoot>, seat: string, name: string) => {
    const t = h.tree(seat, name);
    rmSync(join(h.repo, '.git', 'worktrees', name), { recursive: true, force: true });
    return t;
  };
  const count = (d: string): number => { let n = 0; for (const x of readdirSync(d, { withFileTypes: true })) n += x.isDirectory() ? count(join(d, x.name)) : 1; return n; };

  test('(a) an unreadable folder · (b) an entry lstat cannot read: the real pass keeps the orphan byte-for-byte with git-unreadable · permissions back → still kept fail-closed', () => {
    const h = handRoot();
    const a = orphanIn(h, 'HAND-07', 'locked-dir'); mkdirSync(join(a, 'locked')); writeFileSync(join(a, 'locked', 'work.ts'), 'edit-a\n');
    const b = orphanIn(h, 'HAND-08', 'no-search'); mkdirSync(join(b, 'nox')); writeFileSync(join(b, 'nox', 'work.ts'), 'edit-b\n');
    age(a, new Date('2026-12-01T00:00:00Z')); age(b, new Date('2026-12-01T00:00:00Z'));
    const before = { a: count(a), b: count(b) };
    execFileSync('chmod', ['000', join(a, 'locked')]);      // readdir fails
    execFileSync('chmod', ['644', join(b, 'nox')]);         // readdir works · lstat of its entries fails (no search bit)
    try {
      const r = runHandWtAge({ root: h.root, apply: true, homeDir: tmp('home-') }, deps({ freeMb: [111, 111] }));
      expect(r.removed).toEqual([]);
      expect(r.kept['git-unreadable']).toBe(2);
      expect(existsSync(a) && existsSync(b)).toBe(true);
    } finally { execFileSync('chmod', ['755', join(a, 'locked')]); execFileSync('chmod', ['755', join(b, 'nox')]); }
    expect({ a: count(a), b: count(b) }).toEqual(before);
    expect(readFileSync(join(a, 'locked', 'work.ts'), 'utf8')).toBe('edit-a\n'); expect(readFileSync(join(b, 'nox', 'work.ts'), 'utf8')).toBe('edit-b\n');
    // contrast: readable again → still kept fail-closed because git cannot read an orphan
    age(a, new Date('2026-12-01T00:00:00Z')); age(b, new Date('2026-12-01T00:00:00Z'));
    const r2 = runHandWtAge({ root: h.root, apply: true, homeDir: tmp('home-') }, deps({ freeMb: [111, 111] }));
    expect(r2.removed).toEqual([]);
    expect(r2.kept['git-unreadable']).toBe(2);
  });

  test('FLEET-MISSION-CAPSULE: a finished mission capsule (pid gone · clean tree/ worktree) keeps its receipts and goes · dirty tree or live pid stays · an unknown layout is counted', () => {
    const h = handRoot(); const home = tmp('home-'); const fw = join(home, 'fleet-work'); mkdirSync(fw);
    const capsule = (name: string, pid: number) => {
      const c = join(fw, name); mkdirSync(c);
      git(h.repo, 'worktree', 'add', '-q', '-b', `b-${name}`, join(c, 'tree'));
      writeFileSync(join(c, 'launch.pid'), `${pid}\n`); writeFileSync(join(c, 'receipt.json'), '{"status":"running"}'); writeFileSync(join(c, 'result.md'), 'done');
      return c;
    };
    const done = capsule('fc-202612112035-1', 999999);
    const dirty = capsule('fc-202612112035-2', 999999); writeFileSync(join(dirty, 'tree', 'wip.ts'), 'x');
    const live = capsule('fc-202612112035-3', process.pid);
    mkdirSync(join(fw, 'fc-202612112035-4'));                                   // neither layout
    // r1c must 1: an empty · non-numeric pid cannot prove the launcher ended → kept
    const badPid = capsule('fc-202612112035-5', 999999); writeFileSync(join(badPid, 'launch.pid'), '\n');
    const wordPid = capsule('fc-202612112035-6', 999999); writeFileSync(join(wordPid, 'launch.pid'), 'abc\n');
    // r1c must 2: a tree/ with work in it but no git checkout → kept
    const noGit = join(fw, 'fc-202612112035-7'); mkdirSync(join(noGit, 'tree'), { recursive: true }); writeFileSync(join(noGit, 'tree', 'work.ts'), 'edit');
    writeFileSync(join(noGit, 'launch.pid'), '999999\n');
    for (const c of [done, dirty, live, join(fw, 'fc-202612112035-4'), badPid, wordPid, noGit]) age(c, new Date('2026-12-01T00:00:00Z'));
    const capsuleDeps = deps({ freeMb: [111, 111] });
    const r = runHandWtAge({ root: h.root, apply: true, homeDir: home }, { ...capsuleDeps,
      git: (args, cwd, timeout, env) => args[0] === 'remote' && args[1] === 'get-url'
        ? { status: 0, stdout: 'https://github.com/scene/repo.git' } : capsuleDeps.git(args, cwd, timeout, env) });
    expect(r.removed).toEqual([]);
    expect(existsSync(done)).toBe(true); expect(existsSync(dirty) && existsSync(live)).toBe(true);
    expect(existsSync(badPid) && existsSync(wordPid)).toBe(true);
    expect(readFileSync(join(noGit, 'tree', 'work.ts'), 'utf8')).toBe('edit');
    expect(git(h.repo, 'worktree', 'list')).toContain('fc-202612112035-1');
    expect(r.kept).toMatchObject({ 'not-listed-before': 1, 'fleet-checkout-dirty': 1, 'fleet-pid-in-use': 1, 'fleet-layout-unknown': 1, 'fleet-pid-unreadable': 2, 'fleet-tree-unreadable': 1 });
    expect(readFileSync(join(done, 'receipt.json'), 'utf8')).toBe('{"status":"running"}');
  });
});

test('fleet capsule keeps a key in the installed-tool cache', () => {
  const h = handRoot(); const home = tmp('fleet-key-home-');
  writeFileSync(join(h.repo, '.gitignore'), 'node_modules/\n'); git(h.repo, 'add', '.gitignore'); git(h.repo, 'commit', '-qm', 'ignore installed tools');
  const tree = join(home, 'fleet-work', 'fc-key', 'tree'); mkdirSync(join(tree, '..'), { recursive: true });
  git(h.repo, 'worktree', 'add', '-q', '-b', 'key-case', tree);
  writeFileSync(join(tree, '..', 'launch.pid'), '999999999\n');
  mkdirSync(join(tree, 'node_modules', '.cache', 'tool'), { recursive: true });
  writeFileSync(join(tree, 'node_modules', '.cache', 'tool', 'server.pem'), 'synthetic key');
  const sha = git(tree, 'rev-parse', 'HEAD').trim(); age(join(tree, '..'), new Date('2026-11-01T00:00:00Z'));
  const d = deps({ freeMb: [111, 111] });
  const r = runHandWtAge({ root: h.root, homeDir: home, apply: false, policy: P }, { ...d,
    git: (args, cwd, timeout, env) => args[0] === 'remote' && args[1] === 'get-url' ? { status: 0, stdout: 'https://github.com/scene/repo.git' }
      : args[0] === 'ls-remote' ? { status: 0, stdout: `${sha}\trefs/heads/main\n` } : d.git(args, cwd, timeout, env) });
  expect(r.kept['login or key file']).toBe(1);
  expect(r.removed).not.toContain(tree);
  expect(existsSync(join(tree, 'node_modules', '.cache', 'tool', 'server.pem'))).toBe(true);
});

test('real pass preserves tag-only commits and commits behind stale remote-tracking refs', () => {
  const h = handRoot();
  const origin = join(tmp('origin-'), 'o.git');
  git(h.repo, 'clone', '-q', '--bare', h.repo, origin);
  const parent = join(h.root, 'HAND-01', 'work'); mkdirSync(parent, { recursive: true });
  const clone = (name: string) => {
    const t = join(parent, name); git(h.repo, 'clone', '-q', origin, t);
    git(t, 'config', 'user.email', 't@t'); git(t, 'config', 'user.name', 't'); return t;
  };
  const tagged = clone('tag-only');
  writeFileSync(join(tagged, 'unique'), 'tag only'); git(tagged, 'add', '.'); git(tagged, 'commit', '-qm', 'tag only');
  git(tagged, 'tag', 'only-copy'); git(tagged, 'reset', '--hard', 'HEAD~1');
  const stale = clone('stale-remote');
  git(stale, 'checkout', '-qb', 'lost'); writeFileSync(join(stale, 'unique'), 'stale remote');
  git(stale, 'add', '.'); git(stale, 'commit', '-qm', 'lost'); git(stale, 'push', '-q', 'origin', 'lost');
  git(origin, 'update-ref', '-d', 'refs/heads/lost');
  expect(git(stale, 'rev-parse', 'refs/remotes/origin/lost').trim()).toBe(git(stale, 'rev-parse', 'HEAD').trim());
  const old = new Date('2026-11-01T00:00:00Z'); age(tagged, old); age(stale, old);
  const r = runHandWtAge({ root: h.root, apply: true, policy: P }, deps({ freeMb: [900_000] }));
  expect(r.kept['commits-only-here']).toBe(2);
  expect(existsSync(tagged)).toBe(true); expect(existsSync(stale)).toBe(true);
});

test('a folder whose commits or stash exist nowhere else stays, and so does the home page clone, however old', () => {
  const h = handRoot(); const old = new Date('2026-11-01T00:00:00Z');
  const clone = (name: string) => { const t = join(h.root, 'MK', 'work', name); mkdirSync(join(h.root, 'MK', 'work'), { recursive: true });
    git(h.repo, 'clone', '-q', h.repo, t); git(t, 'config', 'user.email', 't@t'); git(t, 'config', 'user.name', 't'); return t; };
  const commit = (t: string) => { writeFileSync(join(t, 'b.txt'), t); git(t, 'add', '.'); git(t, 'commit', '-qm', 'two'); };
  const site = clone('elanous-site'); const pushed = clone('pushed');
  const unpushed = clone('unpushed'); commit(unpushed);
  const stashed = clone('stashed'); writeFileSync(join(stashed, 'a.txt'), 'edit\n'); git(stashed, 'stash');
  const onBranch = h.tree('HAND-01', 'on-branch'); commit(onBranch);   // its branch stays in the shared repo, which goes with the host
  const detached = h.tree('HAND-01', 'detached'); git(detached, 'checkout', '-q', '--detach'); commit(detached);
  for (const t of [site, pushed, unpushed, stashed, onBranch, detached]) age(t, old);
  const r = runHandWtAge({ root: h.root, apply: true, policy: P }, deps({ freeMb: [900_000] }));
  expect([...r.removed].sort()).toEqual([pushed]);
  expect(r.kept).toEqual({ 'never-remove': 1, 'commits-only-here': 4 });
  for (const t of [site, unpushed, stashed, onBranch, detached]) expect(existsSync(t)).toBe(true);
});

test('REAP-UNKNOWN-NAMED-AND-KEPT: two runs preserve receipt lines with folder names and commits, and truncated tail is ignored', () => {
  const h = handRoot(); const stateRoot = tmp('hand-wt-state-'); const old = new Date('2026-11-01T00:00:00Z');
  const t1 = h.tree('HAND-01', 'run1'); age(t1, old); const c1 = git(t1, 'rev-parse', 'HEAD').trim();
  const receiptFile = handWtAgeReceiptPath(stateRoot);
  const logFile = handWtAgeReceiptLogPath(stateRoot);
  const r1 = runHandWtAge({ root: h.root, stateRoot, apply: true, policy: P }, deps({ freeMb: [900_000] }));
  writeHandWtAgeReceipt(receiptFile, r1);
  const t2 = h.tree('HAND-01', 'run2'); age(t2, old); const c2 = git(t2, 'rev-parse', 'HEAD').trim();
  const r2 = runHandWtAge({ root: h.root, stateRoot, apply: true, policy: { ...P } }, { ...deps({ freeMb: [900_000] }), now: () => new Date(NOW.getTime() + 60_000) });
  writeHandWtAgeReceipt(receiptFile, r2);
  writeFileSync(logFile, `${readFileSync(logFile, 'utf8')}{"schema":"hand-wt-age-receipt/1","cut":`);
  const lines = readHandWtAgeReceiptLog(logFile);
  expect(lines.length).toBe(2);
  expect(lines[0]!.removedCommits).toEqual([{ folder: t1, commit: c1 }]);
  expect(lines[1]!.removedCommits).toEqual([{ folder: t2, commit: c2 }]);
});

test('REAP-UNKNOWN-NAMED-AND-KEPT: origin-unasked at threshold stays silent, above threshold notifies GUARDIAN with all folder names', () => {
  const h = handRoot(); const stateRoot = tmp('hand-wt-guard-'); const old = new Date('2026-11-01T00:00:00Z');
  const policy = { ...P, originUnaskedNotifyAbove: 2 };
  const baseDir = join(h.root, '..');
  const originDir = join(baseDir, 'origin.git');
  const mkClone = (name: string) => {
    const t = join(h.root, 'HAND-01', 'worktrees', name);
    mkdirSync(join(h.root, 'HAND-01', 'worktrees'), { recursive: true });
    git(h.repo, 'clone', '-q', originDir, t);
    age(t, old);
    return t;
  };
  const a = mkClone('u-a'); const b = mkClone('u-b');
  execFileSync('mv', [originDir, `${originDir}.away`]);
  runHandWtAge({ root: h.root, stateRoot, apply: true, policy }, deps({ freeMb: [900_000] }));
  expect(existsSync(join(stateRoot, 'msg', 'messages.db'))).toBe(false);
  execFileSync('mv', [`${originDir}.away`, originDir]);
  const c = mkClone('u-c');
  execFileSync('mv', [originDir, `${originDir}.away`]);
  // Run twice with the exact same state/timestamp -> idempotent single message
  runHandWtAge({ root: h.root, stateRoot, apply: true, policy }, deps({ freeMb: [900_000] }));
  runHandWtAge({ root: h.root, stateRoot, apply: true, policy }, deps({ freeMb: [900_000] }));
  const store = openMsgStoreReadOnly(join(stateRoot, 'msg', 'messages.db'));
  try {
    const inbox = store.listByRecipient('GUARDIAN', 0, 20, { includeAcked: true });
    expect(inbox.length).toBe(1);
    for (const f of [a, b, c]) expect(inbox[0]!.body).toContain(f);
  } finally {
    store.close();
  }
});
