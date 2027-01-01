// REPAIR-LANE kit rules (policy · targets · unrepairable · board · churn count) — literal expectations (rule 11).
import { describe, expect, test } from 'bun:test';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { readAudits, runAudit } from '../landing-audit/live.js';
import { loadAuditPolicy } from '../landing-audit/index.js';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { appendRepairRow, boardOf, classifyTarget, excludedHeads, globRe, hostOrderFor, inParallel, keyCovered, landExcluded, loadRepairPolicy, noteRepairWake, parseRepairPolicy, readExcludedRepairHeads, readRepairRows, readRepairWake, remoteFocused, repairConversion, repairedWaiting, repairLaneLine, selectTargets, smartMergeEngineHash, type RepairPolicy, type RepairRow } from './repair-lane.js';
import { readCases } from '../case-ledger/index.js';
import { runRepairLaneStallPatrol } from '../immune/repair-stall.js';
import { GitWorld } from './fixture.js';
import { appendLedger, isChurnRow, type LedgerRow } from '../../land-graph/land-graph.js';
import { repairRun } from '../../land-graph/repair-run.js';

test('repair selection does not count a persisted semantic conflict as a new refusal', () => {
  const now = Date.parse('2026-12-01T01:00:00.000Z');
  const row = { at: '2026-12-01T00:30:00.000Z', pr: 71, head: 'h71', event: 'smart-merge', result: 'semantic-conflict' };
  const options = { prs: [{ number: 71, head: 'h71', branch: 'b71' }], policy: P, nowMs: now, triage: [], repairRows: [], behind: () => 0 };
  expect(selectTargets({ ...options, landRows: [row, { ...row, persist: true }] }).targets).toEqual([]);
  expect(selectTargets({ ...options, landRows: [row, { ...row, at: '2026-12-01T00:31:00.000Z' }] }).targets[0]?.refusals).toBe(2);
});

// 출처: #41190 scene literals (independent of policy.yaml)
const P: RepairPolicy = { refusalsMin: 2, refusalsMinByClass: {}, windowH: 2, staleBehind: 300, perTickMax: 3, maxFailures: 3, takeMain: [], mainDeletionWins: [], mainWinsKeys: {}, generators: [], fix: [], reworkOwnerFallback: 'DSP', parallel: 2, focusedRoute: 'test-run', landWaitAlarmPerCap: 3 };
const NOW = Date.parse('2026-12-01T01:00:00.000Z');
const at = (min: number) => new Date(NOW - min * 60_000).toISOString();

test('silent door preserves incident without blocking new requests after idle expiry', () => {
  const root = mkdtempSync(join(tmpdir(), 'audit-idle-'));
  const head = (pr: number) => pr.toString(16).padStart(40, '0');
  const basePolicy = loadAuditPolicy();
  const policy = { ...basePolicy, door_stop: { ...basePolicy.door_stop, after: 1 } };
  const audit = (minutes: number, prs: number[]) => {
    const now = NOW + minutes * 60_000;
    writeFileSync(join(root, 'land-graph/ledger.jsonl'), prs.map(pr => JSON.stringify({
      at: new Date(now - 60_000).toISOString(), event: 'decision', action: 'refuse', cls: 'merge-conflict', why: 'needs-merge', pr, head: head(pr),
    })).join('\n') + '\n');
    const result = runAudit({ stateRoot: root, nowMs: now, policy, branchOf: () => 'OP/fix', incidents: null, run: () => ({ rc: 0, out: 'posted' }) });
    if ('reason' in result) throw new Error(result.reason);
    return result;
  };
  try {
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    audit(0, [201]); audit(70, [201]); audit(130, [201]);
    expect(readAudits(root).at(-1)?.doors?.find(d => d.cause === 'no-answer')?.all).toBe(true);
    audit(900, []);
    expect(readAudits(root).at(-1)?.doors?.find(d => d.cause === 'no-answer')).toMatchObject({ all: false, times: 1, prs: ['201@000000000000'], all_until: '2026-12-01T14:10:00.000Z' });
    const fresh = audit(910, [301, 302, 303]);
    expect(fresh.acts.filter(a => a.act === 'repair-one').map(a => [a.pr, a.rc])).toEqual([[301, 0], [302, 0], [303, 0]]);
    expect(readAudits(root).at(-1)?.doors?.some(d => d.cause === 'no-answer')).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

describe('policy.yaml repair_lane', () => {
  test('the shipped section parses with its numbers', () => {
    const p = parseRepairPolicy(readFileSync(join(import.meta.dir, 'policy.yaml'), 'utf8'))!;
    expect([p.refusalsMin, p.windowH, p.staleBehind, p.perTickMax, p.maxFailures, p.reworkOwnerFallback, p.parallel, p.focusedRoute, p.landWaitAlarmPerCap]).toEqual([2, 2, 300, 12, 3, 'DSP', 2, 'test-run', 3]);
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
  test('REPAIR-LANE-SKIP-DRAFTS: a draft never takes a repair slot — not when far behind, not when refused', () => {
    // 출처: 12-07 repair-lane.jsonl — 77 repaired · 3 landed · 39 of 75 traced were drafts (land graph «skip · draft»)
    const r = selectTargets({ prs: [{ number: 401, head: 'h401', branch: 'b401', draft: true, createdAt: at(9000) }, { number: 402, head: 'h402', branch: 'b402', draft: true }, { number: 403, head: 'h403', branch: 'b403', draft: false, createdAt: at(30) }], policy: P, nowMs: NOW,
      landRows: [refused(402, 1), refused(402, 2)], triage: [], repairRows: [], behind: () => 400 });
    expect(r.targets.map(t => t.pr)).toEqual([403]);
    expect(r.waiting).toBe(1);
  });
  test('a PR onto another base (stack · release branch) is never a target — review r1 must-fix', () => {
    const r = selectTargets({ prs: [{ number: 201, head: 'h201', branch: 'b201', base: 'feat/parent' }, { number: 202, head: 'h202', branch: 'b202', base: 'main' }], policy: P, nowMs: NOW,
      landRows: [refused(201, 1), refused(201, 2), refused(202, 1), refused(202, 2)], triage: [], repairRows: [], behind: () => 999 });
    expect(r.targets.map(t => t.pr)).toEqual([202]);
  });
  test('live exclusions are keyed by the exact PR and head and ignore synthetic decisions', () => {
    const root = mkdtempSync(join(tmpdir(), 'repair-heads-'));
    try {
      expect(readExcludedRepairHeads(root, P).size).toBe(0);
      const row = { at: at(0), pr: 101, head: 'old-head', result: 'needs-rebuild', why: 'spent' } as const;
      appendRepairRow(root, row);
      appendRepairRow(root, { ...row, head: 'new-head', synthetic: true });
      const exclusions = readExcludedRepairHeads(root, P);
      expect([...exclusions.keys()]).toEqual(['101@old-head']);
      expect(exclusions.get('101@old-head')?.state).toBe('needs-rebuild');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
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
  test('audit requests renew an existing wake without dropping freshness', () => {
    const root = mkdtempSync(join(tmpdir(), 'repair-wake-request-'));
    try {
      expect(noteRepairWake(root, { pr: 1, head: 'a', at: at(3), freshness: true })).toBe(true);
      expect(noteRepairWake(root, { pr: 1, head: 'a', at: at(2), requested: true })).toBe(true);
      expect(noteRepairWake(root, { pr: 1, head: 'a', at: at(2), requested: true })).toBe(false);
      expect(noteRepairWake(root, { pr: 1, head: 'a', at: at(1), requested: true })).toBe(true);
      expect(readRepairWake(root)?.prs).toEqual([{ pr: 1, head: 'a', at: at(1), freshness: true, requested: true }]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('repaired heads still open = waiting for a land slot · the board line names the cap', () => {
    const rows: RepairRow[] = [{ at: at(5), pr: 1, head: 'a', result: 'repaired', why: '', newHead: 'a2' }, { at: at(5), pr: 2, head: 'b', result: 'repaired', why: '', newHead: 'b2' }];
    expect(repairedWaiting(rows, new Map([[1, 'a2'], [2, 'b3']]))).toBe(1);
    const b = { ...boardOf(rows, new Map([[1, 'a2']]), 5, P, new Date(NOW)), landWait: { repairedWaiting: 1, landCap: 10 } };
    expect(repairLaneLine(b)).toBe('수리 레인 대기 5 · 오늘 수리 2 · 수리 불가 0 · 수리됨 → 착지 대기 1 · land slot cap 10');
  });
  test('readRepairWake rejects non-object roots and drops malformed entries instead of crashing callers', () => {
    const root = mkdtempSync(join(tmpdir(), 'repair-wake-bad-'));
    try {
      mkdirSync(join(root, 'land-graph'), { recursive: true });
      writeFileSync(join(root, 'land-graph', 'repair-wake.json'), JSON.stringify(['not-an-object']));
      expect(readRepairWake(root)).toBeNull();
      writeFileSync(join(root, 'land-graph', 'repair-wake.json'), JSON.stringify({
        at: at(1),
        prs: [null, { pr: 0, head: 'a', at: at(1) }, { pr: 1001, head: '', at: at(1) }, { pr: 1001, head: 'b'.repeat(40), at: at(1) }],
      }));
      expect(readRepairWake(root)?.prs).toEqual([{ pr: 1001, head: 'b'.repeat(40), at: at(1) }]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

  test('decision ratchet refusals never enter merge repair even when stale', () => {
    const prs = [1, 2, 3].map(number => ({ number, head: `h${number}`, branch: `b${number}` }));
    const landRows = [
      { at: at(1), pr: 1, head: 'h1', event: 'decision', action: 'refuse', cls: 'ratchet-preflight' },
      { at: at(1), pr: 2, head: 'h2', event: 'decision', action: 'skip', cls: 'ratchet-preflight' },
      { at: at(1), pr: 3, head: 'h3', event: 'decision', action: 'hold', cls: 'ratchet-preflight' },
    ];
    const out = selectTargets({ prs, policy: P, nowMs: NOW, landRows, triage: [], repairRows: [], behind: () => 400 });
    expect(out.targets.map(t => t.pr)).toEqual([3]);
  });

  test('ratchet refusal excludes exact real head even when stale or conflict triaged, not a new head or synthetic row', () => {
  const prs = [1, 2, 3, 4].map(number => ({ number, head: `h${number}`, branch: `b${number}` }));
  const row = (pr: number, head: string, synthetic = false) => ({ at: at(1), pr, head, event: 'refused', cls: 'ratchet-preflight', synthetic });
  const out = selectTargets({ prs, policy: P, nowMs: NOW, landRows: [row(1, 'h1'), row(2, 'old'), row(3, 'h3', true)],
    triage: [{ pr: 1, head: 'h1', cls: 'incident', why: 'merge-conflict' }], repairRows: [], behind: () => 400 });
  expect(out.targets.map(t => t.pr)).toEqual([2, 3, 4]);
});

test('repair orders decision refusals by their first occurrence, not by PR number', () => {
  const policy = { ...P, refusalsMinByClass: { 'merge-conflict': 1 } };
  const landRows = [
    { at: at(10), pr: 1, head: 'h1', event: 'decision', action: 'refuse', cls: 'merge-conflict', why: 'conflict' },
    { at: at(40), pr: 2, head: 'h2', event: 'decision', action: 'refuse', cls: 'merge-conflict', why: 'conflict' },
  ];
  const result = selectTargets({ prs: [1, 2].map(n => ({ number: n, head: `h${n}`, branch: `b${n}` })), policy, nowMs: NOW, landRows, triage: [], repairRows: [], behind: () => 0 });
  expect(result.targets.map(t => [t.pr, t.since])).toEqual([[2, '2026-12-01T00:20:00.000Z'], [1, '2026-12-01T00:50:00.000Z']]);
});

test('repair targets count decision refusals once per head and reason', () => {
  const row = { at: at(1), pr: 1, head: 'h1', event: 'decision', action: 'refuse', cls: 'merge-conflict', why: 'first' };
  const out = selectTargets({ prs: [{ number: 1, head: 'h1', branch: 'b1' }], policy: P, nowMs: NOW,
    landRows: [row, row, { ...row, action: 'skip', why: 'second' }], triage: [], repairRows: [], behind: () => 0 });
  expect(out.targets.map(t => [t.pr, t.refusals])).toEqual([[1, 2]]);
});

test('ratchet decision excludes its exact head from the main merge repair lane', () => {
  const prs = [{ number: 1, head: 'h1', branch: 'b1' }, { number: 2, head: 'h2', branch: 'b2' }];
  const out = selectTargets({ prs, policy: P, nowMs: NOW,
    landRows: [{ at: at(1), pr: 1, head: 'h1', event: 'decision', action: 'refuse', cls: 'ratchet-preflight' }],
    triage: [{ pr: 1, head: 'h1', cls: 'incident', why: 'merge-conflict' }], repairRows: [], behind: () => 400 });
  expect(out.targets.map(t => t.pr)).toEqual([2]);
});

describe('REPAIR-LANE-SEMANTIC-CACHE-INVALIDATE (Axis 1 registry list_keys settled + Axis 2 engineHash cache invalidation)', () => {
  test('loadRepairPolicy parses registryPaths, registryListKeys, and deterministic smartMergeEngineHash that tracks policy + registry-merge changes', () => {
    const loaded = loadRepairPolicy()!;
    expect(loaded.registryPaths).toEqual([
      'release/public-export.yaml',
      'graphs/policies/ops-values.yaml',
      'graphs/policies/liaison-map.yaml',
      'graphs/policies/tick-spawn.yaml',
      'graphs/policies/stage-slots.yaml',
      'graphs/policies/resource-readiness.yaml',
      'src/ux-sim/worlds/expect/supervisors.json',
      'src/ux-sim/worlds/sim-world-supervisors.yaml',
    ]);
    expect(loaded.registryListKeys).toEqual(['id']);
    expect(loaded.engineHash).toMatch(/^[0-9a-f]{16}$/);

    const hBefore = smartMergeEngineHash({ policyText: 'registry_files:\n  paths: [a.yaml]\n', registryMergeText: 'v1' });
    const hPolicyChanged = smartMergeEngineHash({ policyText: 'registry_files:\n  paths: [a.yaml]\n  list_keys: [id]\n', registryMergeText: 'v1' });
    const hEngineChanged = smartMergeEngineHash({ policyText: 'registry_files:\n  paths: [a.yaml]\n  list_keys: [id]\n', registryMergeText: 'v2' });
    expect(hBefore).not.toBe(hPolicyChanged);
    expect(hPolicyChanged).not.toBe(hEngineChanged);
    expect(smartMergeEngineHash({ policyText: 'registry_files:\n  paths: [a.yaml]\n  list_keys: [id]\n', registryMergeText: 'v2' })).toBe(hEngineChanged);
  });

  test('Axis 1 + Axis 2 in classifyTarget: keyed-list registry files settle as mechanical; stale/legacy semanticOnHead is invalidated while current engineHash stays semantic', () => {
    const regYaml = 'src/ux-sim/worlds/sim-world-supervisors.yaml';
    const regJson = 'src/ux-sim/worlds/expect/supervisors.json';
    const w = new GitWorld({
      [regYaml]: 'scenarios:\n  - { id: A, module: a.ts }\n',
      [regJson]: '{\n  "entries": {\n    "supervisors/A": { "expect": "green" }\n  }\n}\n',
      'src/own.ts': 'export const x = 1;\n',
    });
    try {
      const regOnlyPr = w.onBranch('reg-pr', {
        [regYaml]: 'scenarios:\n  - { id: A, module: a.ts }\n  - { id: PR1, module: pr1.ts }\n',
        [regJson]: '{\n  "entries": {\n    "supervisors/A": { "expect": "green" },\n    "supervisors/PR1": { "expect": "green" }\n  }\n}\n',
      }, 'reg-pr', 'main');
      const codePr = w.onBranch('code-pr', { 'src/own.ts': 'export const x = 2;\n' }, 'code-pr', 'main');
      w.onMain({
        [regYaml]: 'scenarios:\n  - { id: A, module: a.ts }\n  - { id: MAIN1, module: m1.ts }\n',
        [regJson]: '{\n  "entries": {\n    "supervisors/A": { "expect": "green" },\n    "supervisors/MAIN1": { "expect": "green" }\n  }\n}\n',
        'src/own.ts': 'export const x = 3;\n',
      });
      w.l(['fetch', '-q', 'origin', '+refs/heads/*:refs/remotes/origin/*']);
      const main = w.l(['rev-parse', 'origin/main']);

      const polWithoutListKeys: RepairPolicy = { ...P, registryPaths: [regYaml, regJson], registryListKeys: [], engineHash: 'h-v2' };
      const polV2: RepairPolicy = { ...P, registryPaths: [regYaml, regJson], registryListKeys: ['id'], engineHash: 'h-v2' };

      // Without list_keys, registry files are not pre-settled as mechanical
      expect(classifyTarget(w.landRun, { head: regOnlyPr, main, policy: polWithoutListKeys, semanticOnHead: false }).cls).toBe('normal');
      // With list_keys (like #41497), registry-only conflicts settle as mechanical even if an older/legacy semanticOnHead existed
      expect(classifyTarget(w.landRun, { head: regOnlyPr, main, policy: polV2, semanticOnHead: false }).cls).toBe('mechanical');
      expect(classifyTarget(w.landRun, { head: regOnlyPr, main, policy: polV2, semanticOnHead: true, semanticEngineHash: null }).cls).toBe('mechanical');
      expect(classifyTarget(w.landRun, { head: regOnlyPr, main, policy: polV2, semanticOnHead: true, semanticEngineHash: 'h-v1' }).cls).toBe('mechanical');
      // If the CURRENT engineHash itself already proved a semantic clash (e.g. same-id edit) on this head, stay semantic
      expect(classifyTarget(w.landRun, { head: regOnlyPr, main, policy: polV2, semanticOnHead: true, semanticEngineHash: 'h-v2' }).cls).toBe('semantic');

      // Ordinary code conflict: stale/legacy semanticOnHead is invalidated -> normal (1 re-evaluation), matching hash -> semantic
      expect(classifyTarget(w.landRun, { head: codePr, main, policy: polV2, semanticOnHead: true, semanticEngineHash: null }).cls).toBe('normal');
      expect(classifyTarget(w.landRun, { head: codePr, main, policy: polV2, semanticOnHead: true, semanticEngineHash: 'h-v1' }).cls).toBe('normal');
      expect(classifyTarget(w.landRun, { head: codePr, main, policy: polV2, semanticOnHead: true, semanticEngineHash: 'h-v2' }).cls).toBe('semantic');
    } finally {
      w.dispose();
    }
  });

  test('excludedHeads invalidates stale/legacy rework rows on engineHash change while preserving vanished and current-engine rework', () => {
    const rows: RepairRow[] = [
      { at: at(60), pr: 41299, head: 'h1', result: 'rework', why: 'pre-41497 legacy semantic' },
      { at: at(50), pr: 41300, head: 'h2', result: 'rework', why: 'old hash semantic', engineHash: 'h-v1' },
      { at: at(40), pr: 41301, head: 'h3', result: 'rework', why: 'current hash semantic', engineHash: 'h-v2' },
      { at: at(30), pr: 41302, head: 'h4', result: 'vanished', why: 'already on main', engineHash: 'h-v1' },
      { at: at(20), pr: 41303, head: 'h5', result: 'rework', cause: 'train-pretsc', why: 'standalone typecheck failed' },
    ];
    const ex = excludedHeads(rows, { maxFailures: 3, engineHash: 'h-v2' });
    expect([...ex.entries()].map(([k, v]) => `${k}:${v.state}`)).toEqual([
      '41301@h3:rework',
      '41302@h4:vanished',
      '41303@h5:rework',
    ]);
  });

  test('repairRun re-evaluates legacy pre-#41497 semantic-conflict/rework PRs once under new engineHash and never loops on genuine rework', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'repair-cache-inv-'));
    const regYaml = 'src/ux-sim/worlds/sim-world-supervisors.yaml';
    const w = new GitWorld({ [regYaml]: 'scenarios:\n  - { id: A, module: a.ts }\n', 'src/code.ts': 'export const n = 1;\n' });
    try {
      const headReg = w.onBranch('pr-41299', { [regYaml]: 'scenarios:\n  - { id: A, module: a.ts }\n  - { id: B, module: b.ts }\n' }, 'pr-41299', 'main');
      const headCode = w.onBranch('pr-41300', { 'src/code.ts': 'export const n = 2;\n' }, 'pr-41300', 'main');
      w.onMain({ [regYaml]: 'scenarios:\n  - { id: A, module: a.ts }\n  - { id: M, module: m.ts }\n', 'src/code.ts': 'export const n = 3;\n' });
      w.l(['fetch', '-q', 'origin', '+refs/heads/*:refs/remotes/origin/*']);
      const main = w.l(['rev-parse', 'origin/main']);

      // Seed legacy pre-#41497 ledger.jsonl (semantic-conflict without engineHash) AND repair-lane.jsonl (rework without engineHash).
      appendLedger(stateRoot, { at: at(20), pr: 41299, head: headReg, mode: 'live', event: 'smart-merge', result: 'semantic-conflict', why: 'pre-41497 clash' });
      appendLedger(stateRoot, { at: at(19), pr: 41299, head: headReg, mode: 'live', event: 'refused', cls: 'merge-conflict', why: 'conflict' });
      appendLedger(stateRoot, { at: at(18), pr: 41300, head: headCode, mode: 'live', event: 'smart-merge', result: 'semantic-conflict', why: 'pre-41497 code clash' });
      appendLedger(stateRoot, { at: at(17), pr: 41300, head: headCode, mode: 'live', event: 'refused', cls: 'merge-conflict', why: 'conflict' });
      appendRepairRow(stateRoot, { at: at(15), pr: 41299, head: headReg, result: 'rework', why: 'legacy pre-sort semantic' });
      appendRepairRow(stateRoot, { at: at(14), pr: 41300, head: headCode, result: 'rework', why: 'legacy pre-sort semantic' });

      const polV2: RepairPolicy = {
        ...P,
        refusalsMinByClass: { 'merge-conflict': 1 },
        registryPaths: [regYaml],
        registryListKeys: ['id'],
        engineHash: 'h-v2-after-41497',
      };
      // landExcluded under h-v2 must not keep legacy rework rows excluded
      expect(landExcluded(stateRoot, [{ number: 41299, head: headReg }, { number: 41300, head: headCode }], polV2).size).toBe(0);

      const prs = [
        { number: 41299, head: headReg, base: 'main', draft: false, state: 'OPEN' as const, title: 'reg append', author: 'h1', files: [regYaml], headRef: 'pr-41299' },
        { number: 41300, head: headCode, base: 'main', draft: false, state: 'OPEN' as const, title: 'code clash', author: 'h2', files: ['src/code.ts'], headRef: 'pr-41300' },
      ];
      const repairedCalls: Array<{ pr: number; cls?: string }> = [];
      const tick1 = await repairRun({
        stateRoot,
        now: new Date(NOW),
        prs,
        policy: polV2,
        incident: null,
        behind: () => 5,
        classify: (t, semanticOnHead) => classifyTarget(w.landRun, { head: t.head, main, policy: polV2, semanticOnHead }),
        repair: (t) => {
          repairedCalls.push({ pr: t.pr, cls: t.cls });
          if (t.pr === 41299) return { pr: t.pr, head: t.head, result: 'repaired', newHead: 'repaired-41299-head', why: 'merged keyed list' };
          return { pr: t.pr, head: t.head, result: 'rework', why: 'genuine code conflict' };
        },
        post: () => {},
      });

      // Tick 1: BOTH legacy-cached PRs re-evaluated once (0 short-circuited to semantic), 41299 classified mechanical, 41300 normal
      expect(tick1.byClass).toEqual({ vanished: 0, mechanical: 1, semantic: 0, normal: 1 });
      expect(repairedCalls).toEqual([{ pr: 41299, cls: 'mechanical' }, { pr: 41300, cls: 'normal' }]);
      const written = readRepairRows(stateRoot);
      expect(written.some(r => r.pr === 41300 && r.result === 'rework' && r.engineHash === 'h-v2-after-41497')).toBe(true);

      // Tick 2 under the SAME engineHash: 41300 is now excluded by its h-v2 rework row (never loops!)
      const tick2 = await repairRun({
        stateRoot,
        now: new Date(NOW + 60_000),
        prs: [prs[1]!],
        policy: polV2,
        incident: null,
        behind: () => 5,
        classify: (t, semanticOnHead) => classifyTarget(w.landRun, { head: t.head, main, policy: polV2, semanticOnHead }),
        repair: () => { throw new Error('must not re-evaluate genuine h-v2 rework on same engineHash'); },
        post: () => {},
      });
      expect(tick2.targets).toEqual([]);
      expect(tick2.outcomes).toEqual([]);
      expect(landExcluded(stateRoot, [{ number: 41300, head: headCode }], polV2).has(41300)).toBe(true);
    } finally {
      w.dispose();
      rmSync(stateRoot, { recursive: true, force: true });
    }
  });
});

test('REPAIR-LANE-STALL-ALARM: conversion is measured from repaired heads to landed heads', () => {
  const repairs = Array.from({ length: 20 }, (_, i) => ({ at: at(10), pr: i + 1, head: `old${i}`, newHead: `new${i}`, result: 'repaired' as const, why: '' }));
  expect(repairConversion(repairs, [{ at: at(5), pr: 1, head: 'new0', event: 'landed' }], NOW, 45)).toEqual({ repaired: 20, landed: 1 });
});

test('REPAIR-LANE-STALL-ALARM: conversion patrol deduplicates its owner case', () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-conversion-'));
  try {
    for (let i = 0; i < 20; i++) appendRepairRow(root, { at: at(10), pr: i + 1, head: `old${i}`, newHead: `new${i}`, result: 'repaired', why: '' });
    appendLedger(root, { at: at(5), pr: 1, head: 'new0', event: 'landed', mode: 'live' });
    const alerts: string[] = [];
    const args = { stateRoot: root, now: new Date(NOW), by: 'GUARDIAN', alert: (to: string) => alerts.push(to) };
    runRepairLaneStallPatrol(args);
    runRepairLaneStallPatrol(args);
    expect(alerts).toEqual(['TRAIN-MANAGER']);
    expect(readCases(root, 'immune-repair-lane').filter(c => c.id === 'repair-lane:conversion' && c.state !== 'resolved')).toHaveLength(1);
    appendLedger(root, { at: at(4), pr: 2, head: 'new1', event: 'landed', mode: 'live' });
    appendLedger(root, { at: at(3), pr: 3, head: 'new2', event: 'landed', mode: 'live' });
    appendLedger(root, { at: at(2), pr: 4, head: 'new3', event: 'landed', mode: 'live' });
    runRepairLaneStallPatrol(args);
    expect(readCases(root, 'immune-repair-lane').find(c => c.id === 'repair-lane:conversion')?.state).toBe('resolved');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
