// REPAIR-LANE kit rules (policy · targets · unrepairable · board · churn count) — literal expectations (rule 11).
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { boardOf, classifyTarget, excludedHeads, globRe, hostOrderFor, inParallel, keyCovered, noteRepairWake, parseRepairPolicy, readRepairWake, remoteFocused, repairedWaiting, repairLaneLine, selectTargets, type RepairPolicy, type RepairRow } from './repair-lane.js';
import { GitWorld } from './fixture.js';
import { isChurnRow, type LedgerRow } from '../../land-graph/land-graph.js';

// 출처: #41190 scene literals (independent of policy.yaml)
const P: RepairPolicy = { refusalsMin: 2, refusalsMinByClass: {}, windowH: 2, staleBehind: 300, perTickMax: 3, maxFailures: 3, takeMain: [], mainDeletionWins: [], mainWinsKeys: {}, generators: [], fix: [], reworkOwnerFallback: 'DSP', parallel: 2, focusedRoute: 'test-run', landWaitAlarmPerCap: 3 };
const NOW = Date.parse('2026-12-01T01:00:00.000Z');
const at = (min: number) => new Date(NOW - min * 60_000).toISOString();

describe('policy.yaml repair_lane', () => {
  test('the shipped section parses with its numbers', () => {
    const p = parseRepairPolicy(readFileSync(join(import.meta.dir, 'policy.yaml'), 'utf8'))!;
    expect([p.refusalsMin, p.windowH, p.staleBehind, p.perTickMax, p.maxFailures, p.reworkOwnerFallback, p.parallel, p.focusedRoute, p.landWaitAlarmPerCap]).toEqual([2, 2, 300, 12, 3, 'DSP', 6, 'test-run', 3]);
    // REPAIR-ONE-CONFLICT (대표 12-01 14:4x): one merge-conflict / stale-base-revert refusal is enough · main-moved-overlap keeps 2
    expect(p.refusalsMinByClass).toEqual({ 'merge-conflict': 1, 'stale-base-revert': 1 });
    expect(p.mainDeletionWins).toEqual(['src/retired/**', 'src/dashboard/**']);
    expect(p.mainWinsKeys['package.json']).toEqual(['.version']);
  });
  test('missing or malformed section → null (fail-closed)', () => {
    expect(parseRepairPolicy('schema: smart-merge-policy/1\n')).toBeNull();
    const base = 'repair_lane:\n  refusals_min: 2\n  window_h: 2\n  stale_behind: 300\n  per_tick_max: 12\n  max_failures: 3\n  parallel: 6\n  focused_route: test-run\n  land_wait_alarm_per_cap: 3\n';
    expect(parseRepairPolicy(base)!.refusalsMinByClass).toEqual({});
    expect(parseRepairPolicy(`${base}  refusals_min_by_class:\n    merge-conflict: 0\n`)).toBeNull();
    expect(parseRepairPolicy(`${base}  refusals_min_by_class:\n    merge-conflict: one\n`)).toBeNull();
    expect(parseRepairPolicy('repair_lane:\n  refusals_min: 0\n  window_h: 2\n  stale_behind: 3\n  per_tick_max: 1\n  max_failures: 3\n')).toBeNull();
  });
  test('globs and covered keys', () => {
    expect(globRe('src/retired/**').test('src/retired/classic-dashboard/x.ts')).toBe(true);
    expect(globRe('gen/*').test('gen/a/b.txt')).toBe(false);
    expect(globRe('bun.lock').test('bun-lock')).toBe(false);
    expect(keyCovered('.distribution.npx.package', ['.distribution'])).toBe(true);
    expect(keyCovered('.versionx', ['.version'])).toBe(false);
  });
});

describe('targets · unrepairable · board', () => {
  const prs = [101, 102, 103, 104, 105].map(n => ({ number: n, head: `h${n}`, branch: `b${n}` }));
  const refused = (pr: number, min: number, head = `h${pr}`): { at: string; pr: number; head: string; event: string; cls: string } => ({ at: at(min), pr, head, event: 'refused', cls: 'merge-conflict' });
  test('refused twice on the head · triage class c · far behind → targets in order · capped', () => {
    const r = selectTargets({ prs: [...prs, { number: 106, head: 'h106', branch: null }], policy: P, nowMs: NOW,
      landRows: [refused(101, 10), refused(101, 40), refused(102, 10), refused(102, 200), refused(103, 5), refused(103, 6, 'old'), { at: at(3), pr: 104, head: 'h104', event: 'smart-merge', result: 'semantic-conflict' }, { at: at(4), pr: 104, head: 'h104', event: 'smart-merge', result: 'semantic-conflict' }],
      triage: [{ pr: 105, head: 'h105', cls: 'incident', why: 'draft · merge-conflict on this head · case pr-105-merge-conflict' }],
      repairRows: [], behind: h => (h === 'h103' ? 301 : 0) });
    // REPAIR-THROUGHPUT ③ order: the oldest wait first (first churn row on the head: 101 40 min · 103 5 min · 104 4 min · 105 none → last)
    expect(r.targets.map(t => `${t.pr}:${t.why}`)).toEqual(['101:refused 2× in 2h', '103:301 behind main', '104:refused 2× in 2h']);
    expect(r.waiting).toBe(4);
  });
  test('REPAIR-ONE-CONFLICT: one merge-conflict refusal on the head is a target · one main-moved-overlap is not · an old head never', () => {
    const p: RepairPolicy = { ...P, refusalsMinByClass: { 'merge-conflict': 1 } };
    const r = selectTargets({ prs: [301, 302, 303, 304].map(n => ({ number: n, head: `h${n}`, branch: `b${n}` })), policy: p, nowMs: NOW,
      landRows: [refused(301, 30), { at: at(20), pr: 302, head: 'h302', event: 'refused', cls: 'main-moved-overlap' }, refused(303, 10, 'h303-old'), refused(304, 300)],
      triage: [], repairRows: [], behind: () => 5 });
    expect(r.targets.map(t => `${t.pr}:${t.why}`)).toEqual(['301:merge-conflict 1× in 2h']);
    // the same rows under the old single threshold (2) → nobody
    expect(selectTargets({ prs: [{ number: 301, head: 'h301', branch: 'b301' }], policy: P, nowMs: NOW, landRows: [refused(301, 30)], triage: [], repairRows: [], behind: () => 5 }).targets).toEqual([]);
  });
  test('a PR onto another base (stack · release branch) is never a target — review r1 must-fix', () => {
    const r = selectTargets({ prs: [{ number: 201, head: 'h201', branch: 'b201', base: 'feat/parent' }, { number: 202, head: 'h202', branch: 'b202', base: 'main' }], policy: P, nowMs: NOW,
      landRows: [refused(201, 1), refused(201, 2), refused(202, 1), refused(202, 2)], triage: [], repairRows: [], behind: () => 999 });
    expect(r.targets.map(t => t.pr)).toEqual([202]);
  });
  test('3 failed repairs on a head → unrepairable · a rework → off the line · a new head comes back', () => {
    const rows: RepairRow[] = [
      { at: at(90), pr: 101, head: 'h101', result: 'red', why: 'focused RED' }, { at: at(60), pr: 101, head: 'h101', result: 'failed', why: 'guard' },
      { at: at(30), pr: 101, head: 'h101', result: 'red', why: 'focused RED' }, { at: at(20), pr: 102, head: 'h102', result: 'transient', why: 'head-moved' },
      { at: at(20), pr: 103, head: 'h103', result: 'rework', why: 'semantic conflict .version' }, { at: at(10), pr: 104, head: 'h104', result: 'repaired', why: 'merge' },
    ];
    const ex = excludedHeads(rows, P);
    expect([...ex.entries()].map(([k, v]) => `${k}:${v.state}`)).toEqual(['101@h101:unrepairable', '103@h103:rework']);
    const b = boardOf(rows, new Map([[101, 'h101'], [102, 'h102'], [103, 'h103-new'], [104, 'h104b']]), 2, P, new Date(NOW));
    expect(repairLaneLine(b)).toBe('수리 레인 대기 2 · 오늘 수리 1 · 수리 불가 1');
    expect(repairLaneLine(null)).toBe('');
  });
});

describe('churn counts once per PR · head · class (08:40: 28 rows of 4 PRs)', () => {
  test('the same semantic-conflict re-reported each tick counts once · persist rows never', () => {
    const r = (o: Partial<LedgerRow>): LedgerRow => ({ at: at(1), pr: 1, head: 'a', mode: 'live', event: 'smart-merge', result: 'semantic-conflict', ...o });
    const rows = [r({}), r({ at: at(2) }), r({ persist: true }), r({ head: 'b' }), r({ event: 'refused', cls: 'merge-conflict', result: undefined }), r({ event: 'refused', cls: 'merge-conflict', result: undefined })];
    expect(rows.map(x => isChurnRow(x, rows))).toEqual([true, false, false, true, true, false]);
  });
});

// REPAIR-THROUGHPUT (대표 12-01 10:2x) — pre-sort · order · remote focused · parallel · wake dedupe · downstream line.
describe('③ pre-sort on a real git world (git merge-tree · no worktree)', () => {
  test('vanished (already on main · whitespace-only own diff) · mechanical (clean · take_main only) · semantic · normal', () => {
    const w = new GitWorld({ 'a.ts': 'export const a = 1;\n', 'b.ts': 'export const b = 1;\n', 'bun.lock': 'v1\n', 'c.ts': 'export const c = 1;\n', 'd.ts': 'if (x) {\n  y();\n}\n' });
    try {
      const pol: RepairPolicy = { ...P, takeMain: ['bun.lock'] };
      const vanished = w.onBranch('v', { 'a.ts': 'export const a = 2;\n' }, 'v', 'main');      // main later lands the same change (a squash of a twin)
      const spaces = w.onBranch('ws', { 'd.ts': 'if (x) {\n    y();\n}\n' }, 'ws', 'main');   // re-indent only (#40922)
      const clean = w.onBranch('m1', { 'b.ts': 'export const b = 2;\n' }, 'm1', 'main');
      const lock = w.onBranch('m2', { 'bun.lock': 'v-pr\n' }, 'm2', 'main');
      const sem = w.onBranch('s', { 'c.ts': 'export const c = 3;\n' }, 's', 'main');
      w.onMain({ 'a.ts': 'export const a = 2;\n', 'bun.lock': 'v-main\n', 'c.ts': 'export const c = 4;\n' });
      w.l(['fetch', '-q', 'origin', '+refs/heads/*:refs/remotes/origin/*']);
      const main = w.l(['rev-parse', 'origin/main']);
      const c = (head: string, semanticOnHead = false) => classifyTarget(w.landRun, { head, main, policy: pol, semanticOnHead }).cls;
      expect([c(vanished), c(spaces), c(clean), c(lock), c(sem, true), c(sem, false)]).toEqual(['vanished', 'vanished', 'mechanical', 'mechanical', 'semantic', 'normal']);
    } finally { w.dispose(); }
  });
});

describe('③ order and the classes that never take a slot', () => {
  test('roster P0 → mechanical → the oldest wait · vanished / semantic leave the queue', () => {
    const prs = [301, 302, 303, 304, 305, 306].map(n => ({ number: n, head: `h${n}`, branch: `b${n}`, createdAt: at(1000 - n) }));
    const cls: Record<number, 'vanished' | 'mechanical' | 'semantic' | 'normal'> = { 301: 'normal', 302: 'mechanical', 303: 'normal', 304: 'vanished', 305: 'semantic', 306: 'normal' };
    const r = selectTargets({ prs, policy: { ...P, perTickMax: 3 }, nowMs: NOW, landRows: [], triage: [], repairRows: [], behind: () => 400,
      p0: new Set([306]), classify: t => ({ cls: cls[t.pr]!, why: 'scene' }) });
    expect(r.targets.map(t => t.pr)).toEqual([306, 302, 301]);
    expect([r.waiting, r.vanished.map(t => t.pr), r.semantic.map(t => t.pr), r.byClass]).toEqual([4, [304], [305], { vanished: 1, mechanical: 1, semantic: 1, normal: 3 }]);
  });
  test('a vanished row takes the head off the land line', () => {
    const ex = excludedHeads([{ at: at(1), pr: 9, head: 'h9', result: 'vanished', why: 'empty' }], P);
    expect(ex.get('9@h9')?.state).toBe('vanished');
  });
});

describe('② remote focused · parallel', () => {
  test('busy / down host → the next · none ran → transient (never local) · empty list → transient', () => {
    const seen: string[] = [];
    const f = remoteFocused(['gate-a', 'gate-b', 'gate-c'], (h) => { seen.push(h); return h === 'gate-a' ? { kind: 'infra', why: 'ssh down' } : h === 'gate-b' ? { kind: 'busy', why: 'busy 2' } : { kind: 'ran', ok: true, out: '3 pass' }; });
    expect(f('wt', ['x.test.ts'], 'abc')).toEqual({ ok: true, why: '3 pass', host: 'gate-c' });
    expect(seen).toEqual(['gate-a', 'gate-b', 'gate-c']);
    const none = remoteFocused(['gate-a'], () => ({ kind: 'infra', why: 'ssh down' }))('wt', ['x.test.ts'], 'abc');
    expect([none.ok, none.transient]).toEqual([false, true]);
    expect(remoteFocused([], () => { throw new Error('never'); })('wt', ['x.test.ts'], 'abc').transient).toBe(true);
  });
  test('host order rotates per repair · at most n at once', async () => {
    expect([0, 1, 2, 3].map(i => hostOrderFor(['a', 'b', 'c'], i).join(''))).toEqual(['abc', 'bca', 'cab', 'abc']);
    let live = 0; let peak = 0;
    const out = await inParallel([1, 2, 3, 4, 5, 6, 7], 3, async x => { live++; peak = Math.max(peak, live); await new Promise(r => setTimeout(r, 5)); live--; return x * 10; });
    expect([out, peak]).toEqual([[10, 20, 30, 40, 50, 60, 70], 3]);
  });
});

describe('④ wake dedupe · ⑤ downstream line', () => {
  test('a new PR·head rewrites the wake file once · the same head again does not', () => {
    const root = mkdtempSync(join(tmpdir(), 'repair-wake-'));
    try {
      expect([noteRepairWake(root, { pr: 1, head: 'a', at: at(3) }), noteRepairWake(root, { pr: 1, head: 'a', at: at(2) }), noteRepairWake(root, { pr: 1, head: 'b', at: at(1) })]).toEqual([true, false, true]);
      expect(readRepairWake(root)?.prs.map(x => `${x.pr}@${x.head}`)).toEqual(['1@b']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('repaired heads still open = waiting for a land slot · the board line names the cap', () => {
    const rows: RepairRow[] = [{ at: at(5), pr: 1, head: 'a', result: 'repaired', why: '', newHead: 'a2' }, { at: at(5), pr: 2, head: 'b', result: 'repaired', why: '', newHead: 'b2' }];
    expect(repairedWaiting(rows, new Map([[1, 'a2'], [2, 'b3']]))).toBe(1);
    const b = { ...boardOf(rows, new Map([[1, 'a2']]), 5, P, new Date(NOW)), landWait: { repairedWaiting: 1, landCap: 10 } };
    expect(repairLaneLine(b)).toBe('수리 레인 대기 5 · 오늘 수리 2 · 수리 불가 0 · 수리됨 → 착지 대기 1 · land slot cap 10');
  });
});

 test('ratchet refusal excludes exact real head even when stale or conflict triaged, not a new head or synthetic row', () => {
  const prs = [1, 2, 3, 4].map(number => ({ number, head: `h${number}`, branch: `b${number}` }));
  const row = (pr: number, head: string, synthetic = false) => ({ at: at(1), pr, head, event: 'refused', cls: 'ratchet-preflight', synthetic });
  const out = selectTargets({ prs, policy: P, nowMs: NOW, landRows: [row(1, 'h1'), row(2, 'old'), row(3, 'h3', true)],
    triage: [{ pr: 1, head: 'h1', cls: 'incident', why: 'merge-conflict' }], repairRows: [], behind: () => 400 });
  expect(out.targets.map(t => t.pr)).toEqual([2, 3, 4]);
});
