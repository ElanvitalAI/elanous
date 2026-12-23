// OP-CEO-TICK-TIMEOUT-1218 — op-ceo-tick-run ends inside its recipe timeout (180 s) at any worktree count and any per-call cost, and its
// ledger rows land. 12-18 04:46 KST onward: 114 OP worktrees × 3 git calls = 45 s at load 55, then up to 20 remove doors (60 s bound
// each) → every tick killed at 180 s with no row. Synthetic scenes: a fake clock advanced by every git call, lsof and door — «slow»
// (a fixed cost per call) and «worst» (every blocking call hangs until its own timeout · #47710 r1 must 1).
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tickCalls } from '../op-mandate/live.js';
import { loadOpDecide } from './index.js';
import { branchSettled, readSeatWorktrees, runOpDecide, type OpDecidePorts } from './live.js';

const p = loadOpDecide();
const NOW = Date.parse('2026-12-18T06:00:00Z');
const DAY = 24 * 3_600_000;
const RECIPE_TIMEOUT_MS = 180_000; // graphs/triggers/recipes.yaml op-ceo-tick-run
const readOpts = (budgetMs: number) => ({ budgetMs, unusedMin: p.worktree_sweep.unused_min, want: p.worktree_sweep.per_tick_max, nowMs: NOW });

/** <hq>/seats/OP/.claude/wt/<n> — `old` dirs untouched for days, `recent` touched just now · one shared git dir with old HEAD/index */
function hq(old: number, recent: number) {
  const root = mkdtempSync(join(tmpdir(), 'op-ceo-tick-timeout-'));
  const wt = join(root, 'seats/OP/.claude/wt');
  const gitDir = join(root, 'gitdir');
  mkdirSync(gitDir, { recursive: true });
  for (const f of ['HEAD', 'index']) { writeFileSync(join(gitDir, f), 'x'); utimesSync(join(gitDir, f), (NOW - 3 * DAY) / 1000, (NOW - 3 * DAY) / 1000); }
  for (let n = 0; n < old + recent; n++) {
    const d = join(wt, `w${String(n).padStart(3, '0')}`);
    mkdirSync(d, { recursive: true });
    const t = (n < old ? NOW - 2 * DAY - n * 60_000 : NOW - 60_000) / 1000;
    utimesSync(d, t, t);
  }
  return { root, gitDir, close: () => rmSync(root, { recursive: true, force: true }) };
}

/** a host on one fake clock: every git call costs `gitMs` (hang = its whole timeout) and every door `doorMs` */
function host(gitDir: string, gitMs: number | 'hang', doorMs: number) {
  let t = 0;
  const calls = { git: 0, door: 0, lsof: 0 };
  return {
    calls, clock: () => t, tick: (ms: number) => { t += ms; },
    cwds: (timeoutMs: number) => { calls.lsof++; if (gitMs === 'hang') t += timeoutMs; return [] as string[]; },
    git: (_cwd: string, args: readonly string[], timeoutMs: number) => {
      calls.git++;
      if (gitMs === 'hang') { t += timeoutMs; return null; }
      t += gitMs;
      if (args[0] === 'rev-parse') return `${gitDir}\n`;
      if (args.includes('status')) return '';
      return 'OP/some-branch\n';
    },
    door: (_argv: readonly string[]) => { t += doorMs; calls.door++; return { rc: 0, out: 'removed' }; },
  };
}

const heal = { symptom: 'hq-overload', key: 'hq-overload:worktrees', owner: 'OP', door: 'order', orders: [{ cause: 'worktrees', owner: 'OP', order: 'worktree 정리', decide: true, subject: 'OP', value: 114 }] };
const ledgerOf = (state: string) => readFileSync(join(state, p.paths.ledger), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { key: string; reason: string; rc: number | null });

test('read: oldest first · recent dirs skipped without git · probing stops at the read budget (slow git)', () => {
  const h = hq(104, 10);
  try {
    const s = host(h.gitDir, 3_000, 0);
    const r = readSeatWorktrees(h.root, 'seats', '.claude/wt', 'OP', { ...readOpts(p.worktree_sweep.read_budget_sec * 1000), git: s.git, cwds: s.cwds, settled: () => true, clock: s.clock })!;
    expect(r.skipped.recent).toBe(10);
    expect(s.clock()).toBeLessThanOrEqual(p.worktree_sweep.read_budget_sec * 1000 + 3 * 3_000); // ≤ one probe past the check
    expect(r.skipped['read-budget']).toBeGreaterThan(0);
    expect(r.list.length + r.skipped['read-budget']! + r.skipped.recent!).toBe(114);
    expect(r.list[0]!.path.endsWith('w103')).toBe(true); // the oldest dir first
  } finally { h.close(); }
});

test('read: probing stops once per_tick_max candidates are found (fast git — nothing beyond what one tick can remove)', () => {
  const h = hq(104, 0);
  try {
    const s = host(h.gitDir, 1, 0);
    const r = readSeatWorktrees(h.root, 'seats', '.claude/wt', 'OP', { ...readOpts(p.worktree_sweep.read_budget_sec * 1000), git: s.git, cwds: s.cwds, settled: () => true, clock: s.clock })!;
    expect(r.list.length).toBe(p.worktree_sweep.per_tick_max);
    expect(r.skipped['not-probed']).toBe(104 - p.worktree_sweep.per_tick_max);
    expect(s.calls.git).toBe(3 * p.worktree_sweep.per_tick_max);
  } finally { h.close(); }
});

test('read worst case: lsof and every git call hang until their timeout — the read never passes its budget · hung facts kept', () => {
  const h = hq(104, 10);
  try {
    const s = host(h.gitDir, 'hang', 0);
    const budget = p.worktree_sweep.read_budget_sec * 1000;
    const r = readSeatWorktrees(h.root, 'seats', '.claude/wt', 'OP', { ...readOpts(budget), git: s.git, cwds: s.cwds, settled: () => true, clock: s.clock })!;
    expect(s.calls.lsof).toBe(1);
    expect(s.clock()).toBeLessThanOrEqual(budget);
    // a hung probe is unreadable (null) → never a removal candidate
    expect(r.list.every(w => w.clean === null && w.branch === null)).toBe(true);
  } finally { h.close(); }
});

test('scene: 114 worktrees on a slow host — the sweep ends inside the tick and every ledger row lands', () => {
  const h = hq(104, 10);
  const state = mkdtempSync(join(tmpdir(), 'op-ceo-tick-state-'));
  try {
    // slow inputs: 2 s per git call (load 55) · 20 s per remove door (eln start ⊕ a full checkout deleted)
    const s = host(h.gitDir, 2_000, 20_000);
    const ports: OpDecidePorts = {
      crownConflict: () => false, deputyOf: () => null, triggerOf: () => null, clock: s.clock,
      worktrees: (seat) => readSeatWorktrees(h.root, 'seats', '.claude/wt', seat, { ...readOpts(p.worktree_sweep.read_budget_sec * 1000), git: s.git, cwds: s.cwds, settled: () => true, clock: s.clock }),
    };
    const d = runOpDecide({ root: state, nowMs: NOW, heal, door: s.door, ports });
    const removes = s.calls.door - (d.digest ? 1 : 0);
    expect(removes).toBeGreaterThan(0);
    expect(removes).toBeLessThan(p.worktree_sweep.per_tick_max);
    // row loss 0: every remove that ran is on the ledger · the deferred rest is one budget row (the next tick picks it up)
    const ledger = ledgerOf(state);
    expect(ledger.filter(r => r.key.startsWith('hq-overload:worktrees:/')).length).toBe(removes);
    expect(ledger.find(r => r.key === 'hq-overload:worktrees:budget')?.reason).toContain('budget spent');
    expect(d.rows.length).toBe(ledger.length);
  } finally { h.close(); rmSync(state, { recursive: true, force: true }); }
});

test('worst-case tick: every blocking call (eln reads · lsof · git · removes · digest) hangs until its timeout — the tick ends inside the recipe timeout with its ledger', () => {
  const h = hq(104, 10);
  const state = mkdtempSync(join(tmpdir(), 'op-ceo-tick-state-'));
  try {
    const s = host(h.gitDir, 'hang', 0);
    // the live tick's one deadline: every eln call hangs for its whole (clamped) timeout
    const spawns: { argv: string; ms: number }[] = [];
    const calls = tickCalls({ budgetMs: p.tick.budget_sec * 1000, minCallMs: p.tick.min_call_sec * 1000, clock: s.clock,
      call: (argv, ms) => { spawns.push({ argv: argv.join(' '), ms }); s.tick(ms); return { status: null, stdout: '', stderr: '' }; } });
    // the facts reads before the decision step (live main order): fed kpi · side ls · checklist · 20 reply threads
    expect(calls.json(['fed', 'kpi', '--json'], 60_000)).toBeNull();
    calls.json(['side', 'ls', '--json', '--local']);
    calls.json(['release', 'checklist', 'list', '--json']);
    for (let i = 0; i < 20; i++) calls.json(['msg', 'list', '--thread', String(i), '--json']);
    // the decision step: the sweep's read clamped to the tick · removes and the digest go through the same deadline
    const removable = Array.from({ length: 20 }, (_, n) => ({ path: `/s/wt/${n}`, branch: `b${n}`, clean: true, lastUsedMs: NOW - 2 * DAY, cwdInside: false, settled: true, primary: false }));
    const ports: OpDecidePorts = {
      crownConflict: () => false, deputyOf: () => null, triggerOf: () => null, clock: s.clock, remainingMs: calls.remaining,
      worktrees: (seat) => {
        const r = readSeatWorktrees(h.root, 'seats', '.claude/wt', seat, { ...readOpts(Math.min(p.worktree_sweep.read_budget_sec * 1000, calls.remaining())), git: s.git, cwds: s.cwds, settled: () => true, clock: s.clock });
        return r ? { ...r, list: removable } : null; // the read hung (budget spent) · the removes still face the worst case
      },
    };
    const d = runOpDecide({ root: state, nowMs: NOW, heal, door: calls.run, ports });
    // the row is appended after this point by runCeoTick — the whole tick (+ 30 s for bun start · in-process · append) < 180 s
    expect(s.clock()).toBeLessThanOrEqual(p.tick.budget_sec * 1000);
    expect(p.tick.budget_sec * 1000 + 30_000).toBeLessThanOrEqual(RECIPE_TIMEOUT_MS);
    // a remove is never started with less than remove_min_sec left (never cut half-way)
    for (const x of spawns.filter(x => x.argv.includes('worktree remove'))) expect(x.ms).toBeGreaterThanOrEqual(p.worktree_sweep.remove_min_sec * 1000);
    // the ledger landed: every remove attempted is a row · the rest deferred
    const ledger = ledgerOf(state);
    expect(ledger.length).toBe(d.rows.length);
    expect(ledger.some(r => r.key.startsWith('hq-overload:worktrees'))).toBe(true);
  } finally { h.close(); rmSync(state, { recursive: true, force: true }); }
});

test('worst-case removes: the reads are quick but every remove door hangs until its timeout — never past the tick · never started short', () => {
  const state = mkdtempSync(join(tmpdir(), 'op-ceo-tick-state-'));
  try {
    let t = 0;
    const spawns: { argv: string; ms: number }[] = [];
    const calls = tickCalls({ budgetMs: p.tick.budget_sec * 1000, minCallMs: p.tick.min_call_sec * 1000, clock: () => t,
      call: (argv, ms) => { spawns.push({ argv: argv.join(' '), ms }); t += ms; return { status: null, stdout: '', stderr: '' }; } });
    const removable = Array.from({ length: 20 }, (_, n) => ({ path: `/s/wt/${n}`, branch: `b${n}`, clean: true, lastUsedMs: NOW - 2 * DAY, cwdInside: false, settled: true, primary: false }));
    const ports: OpDecidePorts = { crownConflict: () => false, deputyOf: () => null, triggerOf: () => null, clock: () => t, remainingMs: calls.remaining,
      worktrees: () => ({ repo: '/s', list: removable, skipped: {} }) };
    const d = runOpDecide({ root: state, nowMs: NOW, heal, door: calls.run, ports });
    expect(t).toBeLessThanOrEqual(p.tick.budget_sec * 1000);
    const removes = spawns.filter(x => x.argv.includes('worktree remove'));
    expect(removes.length).toBeGreaterThan(0);
    for (const x of removes) expect(x.ms).toBeGreaterThanOrEqual(p.worktree_sweep.remove_min_sec * 1000);
    // the removes' share: the act budget ⊕ the last started door's own bound (60 s) — the rest of the tick stays for the digest
    expect(removes.reduce((a, x) => a + x.ms, 0)).toBeLessThanOrEqual(p.worktree_sweep.act_budget_sec * 1000 + 60_000);
    const ledger = ledgerOf(state);
    expect(ledger.filter(r => r.key.startsWith('hq-overload:worktrees:/')).length).toBe(removes.length);
    expect(ledger.find(r => r.key === 'hq-overload:worktrees:budget')?.reason).toContain('act-budget');
    expect(ledger.length).toBe(d.rows.length);
  } finally { rmSync(state, { recursive: true, force: true }); }
});

test('a remove is not started with less than remove_min_sec left on the tick (never cut half-way by the kill)', () => {
  const state = mkdtempSync(join(tmpdir(), 'op-ceo-tick-state-'));
  try {
    let t = 0;
    const spawns: string[] = [];
    const calls = tickCalls({ budgetMs: p.tick.budget_sec * 1000, minCallMs: p.tick.min_call_sec * 1000, clock: () => t,
      call: (argv, ms) => { spawns.push(argv.join(' ')); t += ms; return { status: null, stdout: '', stderr: '' }; } });
    t = p.tick.budget_sec * 1000 - (p.worktree_sweep.remove_min_sec * 1000 - 5_000); // the facts reads left less than remove_min_sec
    const removable = [{ path: '/s/wt/0', branch: 'b0', clean: true, lastUsedMs: NOW - 2 * DAY, cwdInside: false, settled: true, primary: false }];
    const ports: OpDecidePorts = { crownConflict: () => false, deputyOf: () => null, triggerOf: () => null, clock: () => t, remainingMs: calls.remaining,
      worktrees: () => ({ repo: '/s', list: removable, skipped: {} }) };
    runOpDecide({ root: state, nowMs: NOW, heal, door: calls.run, ports });
    expect(spawns.filter(x => x.includes('worktree remove'))).toEqual([]);
    expect(ledgerOf(state).find(r => r.reason.includes('act-budget'))).toBeDefined();
  } finally { rmSync(state, { recursive: true, force: true }); }
});

test('per_tick_max caps tick-originated decisions and defers the overflow to the next tick without loss', () => {
  const state = mkdtempSync(join(tmpdir(), 'op-decide-tick-cap-'));
  try {
    const cappedPolicy = loadOpDecide(undefined, [{
      kind: 'knob', id: 'GUARDIAN:op-decide.per_tick_max:2026-12-19T00:00:00Z',
      elan: 'GUARDIAN', knob: 'op-decide.per_tick_max', from: 5, to: 1, clamp: [1, 5],
      at: '2026-12-19T00:00:00Z', reason: 'cap to 1', status: 'kept', verify_at: '2026-12-19T00:00:00Z',
      revert_if: '', why: 'test', clamped: false,
    }]);
    expect(cappedPolicy.per_tick_max).toBe(1);
    const multiCauseHeal = {
      symptom: 'hq-overload',
      key: 'hq-overload:worktrees',
      owner: 'OP',
      door: 'order',
      orders: [
        { cause: 'worktrees', owner: 'OP', order: 'worktree 정리 OP', decide: true, subject: 'OP', value: 114 },
        { cause: 'worktrees', owner: 'OP', order: 'worktree 정리 TC', decide: true, subject: 'TC', value: 80 },
      ],
    };
    const sweptSeats: string[] = [];
    const ports: OpDecidePorts = {
      crownConflict: () => false,
      deputyOf: () => null,
      triggerOf: () => null,
      worktrees: (seat) => {
        sweptSeats.push(seat);
        return { repo: `/s/${seat}`, list: [{ path: `/s/${seat}/wt/0`, branch: 'b0', clean: true, lastUsedMs: NOW - 2 * DAY, cwdInside: false, settled: true, primary: false }], skipped: {} };
      },
    };
    const executed: string[] = [];
    const door = (argv: readonly string[]) => {
      if (argv.includes('worktree')) executed.push(argv.join(' '));
      return { rc: 0, out: 'ok' };
    };
    const t1 = runOpDecide({ root: state, nowMs: NOW, heal: multiCauseHeal, door, ports, policy: cappedPolicy });
    expect(t1.rows.length).toBe(1);
    expect(t1.deferred).toBe(1);
    expect(sweptSeats).toEqual(['OP']);
    expect(executed.length).toBe(1);

    const t2 = runOpDecide({ root: state, nowMs: NOW + 60_000, heal: null, door, ports, policy: cappedPolicy });
    expect(t2.rows.length).toBe(1);
    expect(t2.deferred).toBe(0);
    expect(t2.rows[0]!.subject).toBe('TC');
    expect(t2.rows[0]!.kind).toBe('worktree-sweep');
    expect(sweptSeats).toEqual(['OP', 'TC']);
    expect(executed.length).toBe(2);
    expect(ledgerOf(state).length).toBe(2);
  } finally { rmSync(state, { recursive: true, force: true }); }
});

test('WORKTREE-SWEEP-LANDED: only finished work goes — on main, or a PR closed at this very commit', () => {
  const settled = (o: { ahead?: string | null; prs?: { state: string; head: { sha: string } }[] | null; ignored?: string }) => branchSettled('/none', 'OP/x', {
    git: (_c, a) => (a.includes('--ignored') ? o.ignored ?? '' : a[0] === 'rev-list' ? o.ahead ?? null : 'sha1\n'), prs: () => o.prs ?? null });
  const pr = (state: string, sha = 'sha1') => ({ state, head: { sha } });
  expect(settled({ ahead: '0\n' })).toBe(true);
  expect(settled({ ahead: '3\n', prs: [pr('closed')] })).toBe(true);
  expect(settled({ ahead: '3\n', prs: [pr('closed', 'older')] })).toBe(false); // a commit after the PR closed
  expect(settled({ ahead: '3\n', prs: [pr('closed'), pr('open')] })).toBe(false);
  expect(settled({ ahead: '3\n', prs: [] })).toBe(false); // never sent as a PR
  expect(settled({ ahead: '3\n', prs: null })).toBeNull();
  expect(settled({ ahead: '0\n', ignored: '!! notes.md\0' })).not.toBe(true);
});

test('read entrance keeps a tree when an open PR is on page two', () => {
  const h = hq(1, 0);
  try {
    const s = host(h.gitDir, 1, 0);
    const closed = { state: 'closed', head: { sha: h.gitDir } };
    const open = { state: 'open', head: { sha: h.gitDir } };
    const r = readSeatWorktrees(h.root, 'seats', '.claude/wt', 'OP', {
      ...readOpts(10_000), git: s.git, cwds: s.cwds, clock: s.clock,
      gh: (args) => ({ exitCode: 0, stdout: JSON.stringify(args.includes('--paginate') ? [[closed], [open]] : [closed]) }),
    })!;
    expect(r.list).toHaveLength(1);
    expect(r.list[0]!.settled).toBe(false);
  } finally { h.close(); }
});

test('read entrance advances across ticks when oldest PR lookups consume each read budget', () => {
  const h = hq(3, 0);
  try {
    const s = host(h.gitDir, 1, 0);
    const checked: string[] = [];
    let last: ReturnType<typeof readSeatWorktrees>;
    for (let tick = 0; tick < 3; tick++) {
      last = readSeatWorktrees(h.root, 'seats', '.claude/wt', 'OP', {
        ...readOpts(20), git: s.git, cwds: s.cwds, clock: s.clock,
        settled: (path) => { checked.push(path); s.tick(17); return path.endsWith('w000'); },
      })!;
    }
    expect(checked.map(path => path.slice(path.lastIndexOf('/') + 1))).toEqual(['w002', 'w001', 'w000']);
    expect(last!.list.some(w => w.path.endsWith('w000') && w.settled === true)).toBe(true);
  } finally { h.close(); }
});
