// kit/canary — literal expectations (OPS-RULES 11: expected values are written out, never derived from the product's constants).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  buildOf, cancelSupersededWorkerJobs, decide, emptyCanaryState, enqueueCanaryWorkerJob, expandArgv, extractValue, healthyBuild, isRegression, judgeReading, kpiOf, lastHealthyBuild, noteBuild, noteRollback, noteRollbackReversed, parseCanaryPack,
  parseProbeOverrides, preInstallStall, readCanaryState, rollbackCard, settleCanaryWorkerJob, unmeasuredOf, versionDirSha, writeCanaryState, type CanaryPolicy, type CanaryState, type ProbeSpec, type Reading,
} from './index.js';

const REPO = resolve(import.meta.dir, '../../..');
const P: CanaryPolicy = {
  windowMin: 30, confirmReads: 2, confirmGapSec: 60, rollbacksPerShaMax: 1, verifyMin: 15, stepTimeoutSec: 120, suspectsMax: 12, falseRollbackWindowH: 168, unmeasuredRetries: 1, restartSettleMin: 5,
  tickBudgetSec: 90, heavyFloorSec: 15, threadObserveBudgetSec: 45, threadLadderBudgetSec: 30, threadObserveLagTargetMin: 10, threadLadderLagTargetMin: 15, threadBacklogTicks: 3, canaryStallAfterMin: 15,
};
/** RAIL-CANARY-ATTRIBUTION: the previous build was seen healthy and the restart rung already ran on the new one (→ a rollback is judged). */
const ready = (s: CanaryState, prev: string, sha: string): void => { s.readings[prev] = { 'seat-panes': ok(24), 'fed-hands': ok(16) }; s.restarted[sha] = T(0).toISOString(); };
const T = (min: number) => new Date(Date.parse('2026-11-28T14:00:00Z') + min * 60_000);
const ok = (v: number): Reading => ({ ok: true, value: v, detail: String(v), at: T(0).toISOString() });
const bad = (v: number): Reading => ({ ok: false, value: v, detail: `bad ${v}`, at: T(0).toISOString() });
const B = (sha: string, prev: string | null, ia: number | null) => ({ sha, previousSha: prev, previousDir: prev ? `versions/0.3.40-dev.0-${prev}` : null, installedAt: ia === null ? null : T(ia).toISOString() });

describe('the shipped pack graphs/policies/rail-canary.yaml', () => {
  test('parses clean · probes in order · the doors are argv lists', () => {
    const r = parseCanaryPack(readFileSync(join(REPO, 'graphs', 'policies', 'rail-canary.yaml'), 'utf8'));
    expect(r.errors).toEqual([]);
    expect(r.pack!.probes.map(p => `${p.id}:${p.read.kind}`)).toEqual(['main-status-age:file', 'seat-panes:cmd', 'origin-slug:cmd', 'land-tick-age:file', 'op-gh-budget:sensor', 'fed-hands:file', 'guardian-lint:cmd']);
    expect(r.pack!.probes.map(p => JSON.stringify(p.failIf))).toEqual(['{"over":0}', '{"dropPctOver":50}', '{"notMatch":"github\\\\.com[:/][^/\\\\s]+/[^/\\\\s]+"}', '{"over":25}', '{"over":95}', '{"under":1}', '{"exitNonzero":true}']);
    expect(r.pack!.probes.map(p => p.onFail)).toEqual(['card', 'rollback', 'rollback', 'rollback', 'rollback', 'rollback', 'rollback']);
    expect(r.pack!.rollback).toEqual(['{eln}', 'self-update', '--rollback', '--json']);
    expect(r.pack!.undo).toEqual(['{eln}', 'self-update', '--rollback', '--json']);
    expect(r.pack!.restart.map(s => `${s.id}:${s.optional}:${s.argv.join(' ')}`)).toEqual(['els:false:launchctl kickstart -k gui/{uid}/dev.elanous.els', 'nexus:true:launchctl kickstart -k gui/{uid}/com.elanous.nexus']);
    expect(r.pack!.build).toEqual({ file: '{installRoot}/install.json', shaPath: 'commit', previousPath: 'previous', installedAtPath: 'installedAt' });
  });
  test('a pack without doors or with a bad probe is refused (never half-loaded)', () => {
    const r = parseCanaryPack('schema: 1\nbuild: { file: x }\nprobes:\n  - { id: Bad, read: { cmd: [] }, fail_if: {} }\nsuspects: { repo: r }\n');
    expect(r.pack).toBeNull();
    expect(r.errors).toEqual(['probes[0].id must match /^[a-z][a-z0-9-]{0,62}$/u', 'probes needs at least one probe', 'rollback.cmd must be the existing rollback door as an argv list', 'rollback.undo must be the argv that re-installs the new build (every executed act is reversible)']);
    const r2 = parseCanaryPack('schema: 1\nbuild: { file: x }\nprobes:\n  - { id: a, read: { cmd: [x] }, fail_if: { over: 1 } }\n  - { id: b, read: { sensor: nope }, fail_if: { under: 1 } }\nrollback: { cmd: [r], undo: [u] }\nsuspects: { repo: r }\n');
    expect(r2.errors).toEqual(['probes[0].read.timeout_sec is required (a hung probe must end)', 'probes[1].read.sensor nope is not one of gh-graphql-used-pct']);
  });
});

describe('values', () => {
  const now = Date.parse('2026-11-28T14:30:00Z');
  test('count rows with a seat · sum of paths · age of a field · a missing path is null (never 0)', () => {
    const panes = { panes: [{ seat: 'OP' }, { seat: null }, { seat: 'HAND-1' }, {}, { seat: '' }] };
    expect(extractValue(panes, { path: 'panes', countPresent: 'seat', sum: null, ageOf: null }, now)).toBe(2);
    expect(extractValue(panes, { path: 'panes', countPresent: null, sum: null, ageOf: null }, now)).toBe(5);
    const fed = { totals: { hands: { idle: 0, holding: 8, working: 8, noPane: 52 } } };
    expect(extractValue(fed, { path: null, countPresent: null, sum: ['totals.hands.idle', 'totals.hands.holding', 'totals.hands.working'], ageOf: null }, now)).toBe(16);
    expect(extractValue(fed, { path: null, countPresent: null, sum: ['totals.hands.idle', 'totals.hands.gone'], ageOf: null }, now)).toBeNull();
    expect(extractValue({ at: '2026-11-28T14:18:00Z' }, { path: null, countPresent: null, sum: null, ageOf: 'at' }, now)).toBe(12);
    expect(extractValue({ at: 'never' }, { path: null, countPresent: null, sum: null, ageOf: 'at' }, now)).toBeNull();
    expect(extractValue({ x: { y: 'z' } }, { path: 'x.y', countPresent: null, sum: null, ageOf: null }, now)).toBeNull();
  });
  test('install.json → sha12 · previous sha from the version dir · {eln} spreads', () => {
    expect(versionDirSha('versions/0.3.39-dev.0-fd6a1b132335')).toBe('fd6a1b132335');
    expect(versionDirSha('versions/0.3.39-a186abf1df63-dirty')).toBe('a186abf1df63');
    expect(versionDirSha(null)).toBeNull();
    const rec = { commit: 'a186abf1df6304e4321d00043c58ecd667cc39c1', previous: 'versions/0.3.39-dev.0-fd6a1b132335', installedAt: '2026-11-28T14:41:09Z' };
    expect(buildOf(rec, { file: 'x', shaPath: 'commit', previousPath: 'previous', installedAtPath: 'installedAt' }))
      .toEqual({ sha: 'a186abf1df63', previousSha: 'fd6a1b132335', previousDir: 'versions/0.3.39-dev.0-fd6a1b132335', installedAt: '2026-11-28T14:41:09Z' });
    expect(buildOf({ commit: 'unknown' }, { file: 'x', shaPath: 'commit', previousPath: 'previous', installedAtPath: 'installedAt' })).toBeNull();
    expect(expandArgv(['{eln}', 'side', 'ls', 'gui/{uid}/x', '{stateRoot}/l/{date}.jsonl'], { stateRoot: '/s', installRoot: '/i', hqRepo: '/h', uid: '501', eln: ['bun', '/p/bin/elanous.mjs'] }, T(0)))
      .toEqual(['bun', '/p/bin/elanous.mjs', 'side', 'ls', 'gui/501/x', '/s/l/20261128.jsonl']);
  });
});

describe('one probe judgment', () => {
  const drop: ProbeSpec = { id: 'seat-panes', what: '', read: { kind: 'sensor', sensor: 'x', args: {} }, failIf: { dropPctOver: 50 }, errorIsFail: true };
  const origin: ProbeSpec = { id: 'origin-slug', what: '', read: { kind: 'sensor', sensor: 'x', args: {} }, failIf: { notMatch: 'github\\.com[:/][^/\\s]+/[^/\\s]+' }, errorIsFail: false };
  const at = '2026-11-28T14:00:00.000Z';
  test('drop vs the previous build · no previous reading = ok (cannot drop) · error by error_is_fail', () => {
    expect(judgeReading(drop, { value: 0 }, ok(24), at)).toEqual({ ok: false, value: 0, detail: '24→0 (−100% > 50%)', at });
    expect(judgeReading(drop, { value: 13 }, ok(24), at)).toEqual({ ok: true, value: 13, detail: '24→13', at });
    expect(judgeReading(drop, { value: 0 }, undefined, at)).toEqual({ ok: true, value: 0, detail: '0', at });
    // a read that failed is «측정 못 함» (ok null) even with error_is_fail — never a fail (12-02 09:41 false rollback)
    expect(judgeReading(drop, { value: null, error: 'els: exit 1' }, ok(24), at)).toEqual({ ok: null, value: null, detail: '측정 못 함 · els: exit 1', at, unmeasured: true });
    expect(judgeReading(origin, { value: null, error: 'git: exit 128' }, ok(1), at)).toEqual({ ok: null, value: null, detail: '측정 못 함 · git: exit 128', at, unmeasured: true });
  });
  test('origin text: a GitHub slug passes · a mirror path fails', () => {
    expect(judgeReading(origin, { value: 1, text: 'git@github.com:joosung80/elanous-agent.git\n' }, undefined, at).ok).toBe(true);
    expect(judgeReading(origin, { value: 1, text: 'https://github.com/joosung80/elanous-agent\n' }, undefined, at).ok).toBe(true);
    expect(judgeReading(origin, { value: 1, text: '/Users/x/hq/mirror/elanous-agent.git\n' }, undefined, at))
      .toEqual({ ok: false, value: 0, detail: '«/Users/x/hq/mirror/elanous-agent.git» ≠ /github\\.com[:/][^/\\s]+/[^/\\s]+/', at });
  });
  test('a regression needs a pass on the previous build', () => {
    expect(isRegression(bad(0), ok(24))).toBe(true);
    expect(isRegression(bad(0), bad(0))).toBe(false);
    expect(isRegression(bad(0), undefined)).toBe(false);
    expect(isRegression({ ok: null, value: null, detail: '', at }, ok(24))).toBe(false);
  });
});

describe('측정 못 함 ≠ 회귀 (12-02 09:41 RAIL-CANARY 933fb8729365 → 27090cd7766d on `els side ls: timeout 20s`)', () => {
  const panes: ProbeSpec = { id: 'seat-panes', what: '', read: { kind: 'cmd', argv: ['els'], timeoutSec: 20, json: null }, failIf: { dropPctOver: 25 }, errorIsFail: true };
  const at = '2026-12-02T00:40:00.000Z';
  const base = { 'seat-panes': { ok: true, value: 28, detail: '28', at } } as const;
  const swapped = () => { const s = emptyCanaryState(); noteBuild(s, B('aaaaaaaaaaaa', null, -60), T(-10)); noteBuild(s, B('bbbbbbbbbbbb', 'aaaaaaaaaaaa', 0), T(1)); ready(s, 'aaaaaaaaaaaa', 'bbbbbbbbbbbb'); return s; };
  test('a timeout read → ok null · not a regression · no rollback inside the window', async () => {
    const r = judgeReading(panes, { value: null, error: 'bun elanous.mjs side ls: timeout 20s' }, base['seat-panes'], at);
    expect(r).toEqual({ ok: null, value: null, detail: '측정 못 함 · bun elanous.mjs side ls: timeout 20s', at, unmeasured: true });
    expect(isRegression(r, base['seat-panes'])).toBe(false);
    expect(unmeasuredOf([panes], { 'seat-panes': r }, base)).toEqual(['seat-panes']);
    const s = swapped();
    expect(await decide(s, B('bbbbbbbbbbbb', 'aaaaaaaaaaaa', 0), [], { 'seat-panes': r }, P, T(6), ['seat-panes'])).toEqual({ kind: 'none', why: 'no measured regression (측정 못 함: seat-panes)' });
    expect(s.unmeasured).toEqual({ 'seat-panes': '2026-11-28T14:06:00.000Z' });
    expect(s.rollbacks).toEqual([]);
  });
  test('a real drop 28 → 20 (−29% > 25%) → rollback 1', async () => {
    const r = judgeReading(panes, { value: 20 }, base['seat-panes'], at);
    expect(r).toEqual({ ok: false, value: 20, detail: '28→20 (−29% > 25%)', at });
    expect(isRegression(r, base['seat-panes'])).toBe(true);
    const s = swapped();
    expect(await decide(s, B('bbbbbbbbbbbb', 'aaaaaaaaaaaa', 0), ['seat-panes'], { 'seat-panes': r }, P, T(6), [])).toEqual({ kind: 'rollback', from: 'bbbbbbbbbbbb', to: 'aaaaaaaaaaaa', probes: ['seat-panes'] });
  });
  test('timeout then a measured re-read → cleared · no card when the window closes', async () => {
    const s = swapped();
    await decide(s, B('bbbbbbbbbbbb', 'aaaaaaaaaaaa', 0), [], {}, P, T(6), ['seat-panes']);
    expect(await decide(s, B('bbbbbbbbbbbb', 'aaaaaaaaaaaa', 0), [], { 'seat-panes': { ok: true, value: 27, detail: '28→27', at } }, P, T(11), [])).toEqual({ kind: 'none', why: 'no regression' });
    expect(s.unmeasured).toEqual({});
    expect(await decide(s, B('bbbbbbbbbbbb', 'aaaaaaaaaaaa', 0), [], {}, P, T(31), [])).toEqual({ kind: 'none', why: 'outside the watch window — baseline only' });
  });
  test('unmeasured to the end of the window → one «측정 불가» decision (a card), never a rollback', async () => {
    const s = swapped();
    for (const m of [6, 11, 16, 21, 26]) await decide(s, B('bbbbbbbbbbbb', 'aaaaaaaaaaaa', 0), [], {}, P, T(m), ['seat-panes']);
    expect(await decide(s, B('bbbbbbbbbbbb', 'aaaaaaaaaaaa', 0), [], {}, P, T(31), [])).toEqual({ kind: 'unmeasured', sha: 'bbbbbbbbbbbb', probes: ['seat-panes'],
      why: '감시 창 30분 동안 seat-panes 를 재지 못했다 (처음 2026-11-28T14:06:00.000Z) — 되돌리지 않음' });
    expect(s.rollbacks).toEqual([]);
  });
  test('a probe without error_is_fail · or one the previous build never passed → not tracked', () => {
    const r = judgeReading(panes, { value: null, error: 'x: timeout 20s' }, undefined, at);
    expect(unmeasuredOf([{ ...panes, errorIsFail: false }], { 'seat-panes': r }, base)).toEqual([]);
    expect(unmeasuredOf([panes], { 'seat-panes': r }, {})).toEqual([]);
  });
});

describe('the swap state machine', () => {
  test('first sight = baseline · a swap opens the window · regression → rollback to the watched build · landed → verify fixed', async () => {
    const s = emptyCanaryState();
    expect(noteBuild(s, B('aaaaaaaaaaaa', 'zzzzzzzzzzzz', -60), T(-10))).toBe('first');
    expect(await decide(s, B('aaaaaaaaaaaa', 'zzzzzzzzzzzz', -60), ['seat-panes'], {}, P, T(-10))).toEqual({ kind: 'none', why: 'no swap to watch (first)' });
    expect(noteBuild(s, B('bbbbbbbbbbbb', 'aaaaaaaaaaaa', 0), T(1))).toBe('swap');
    expect([s.sha, s.prevSha, s.swapAt, s.origin]).toEqual(['bbbbbbbbbbbb', 'aaaaaaaaaaaa', '2026-11-28T14:00:00.000Z', 'swap']);
    expect(await decide(s, B('bbbbbbbbbbbb', 'aaaaaaaaaaaa', 0), [], {}, P, T(1))).toEqual({ kind: 'none', why: 'no regression' });
    ready(s, 'aaaaaaaaaaaa', 'bbbbbbbbbbbb');
    const d = await decide(s, B('bbbbbbbbbbbb', 'aaaaaaaaaaaa', 0), ['seat-panes', 'fed-hands'], {}, P, T(6));
    expect(d).toEqual({ kind: 'rollback', from: 'bbbbbbbbbbbb', to: 'aaaaaaaaaaaa', probes: ['seat-panes', 'fed-hands'] });
    expect(kpiOf(s, P, T(8))).toEqual({ canary_fail_to_rollback_minutes: 2, false_rollbacks: 0 });
    const row = noteRollback(s, d as Extract<typeof d, { kind: 'rollback' }>, T(8));
    expect(row).toEqual({ from: 'bbbbbbbbbbbb', to: 'aaaaaaaaaaaa', at: '2026-11-28T14:08:00.000Z', failSince: '2026-11-28T14:06:00.000Z', probes: ['seat-panes', 'fed-hands'], minutes: 2, verdict: 'pending' });
    expect(noteBuild(s, B('aaaaaaaaaaaa', 'bbbbbbbbbbbb', 8), T(9))).toBe('same');
    expect(await decide(s, B('aaaaaaaaaaaa', 'bbbbbbbbbbbb', 8), [], { 'seat-panes': ok(24), 'fed-hands': ok(16) }, P, T(13))).toEqual({ kind: 'none', why: 'rollback verified — seat-panes, fed-hands back on aaaaaaaaaaaa' });
    expect(s.rollbacks.map(r => r.verdict)).toEqual(['fixed']);
    expect(kpiOf(s, P, T(13))).toEqual({ canary_fail_to_rollback_minutes: 0, false_rollbacks: 0 });
  });
  test('the same sha re-installed and regressing again → limit (no second rollback) · an unwatched previous → no-target', async () => {
    const s = emptyCanaryState();
    noteBuild(s, B('aaaaaaaaaaaa', null, -60), T(-10)); noteBuild(s, B('cccccccccccc', 'aaaaaaaaaaaa', 0), T(1)); ready(s, 'aaaaaaaaaaaa', 'cccccccccccc');
    const d = await decide(s, B('cccccccccccc', 'aaaaaaaaaaaa', 0), ['seat-panes'], {}, P, T(6));
    noteRollback(s, d as Extract<typeof d, { kind: 'rollback' }>, T(6));
    noteBuild(s, B('cccccccccccc', 'aaaaaaaaaaaa', 120), T(121));
    expect(await decide(s, B('cccccccccccc', 'aaaaaaaaaaaa', 120), ['seat-panes'], {}, P, T(126))).toEqual({ kind: 'limit', sha: 'cccccccccccc', probes: ['seat-panes'], why: 'cccccccccccc was rolled back 1× already — not again' });
    const u = emptyCanaryState();
    noteBuild(u, B('aaaaaaaaaaaa', null, -60), T(-10)); noteBuild(u, B('dddddddddddd', 'eeeeeeeeeeee', 0), T(1));
    expect(await decide(u, B('dddddddddddd', 'eeeeeeeeeeee', 0), ['origin-slug'], {}, P, T(6)))
      .toEqual({ kind: 'no-target', sha: 'dddddddddddd', probes: ['origin-slug'], why: 'install.json previous (versions/0.3.40-dev.0-eeeeeeeeeeee) is not the build watched healthy (aaaaaaaaaaaa)' });
  });
  test('outside the window = baseline only · a rollback that did not fix → false rollback after verify_min', async () => {
    const s = emptyCanaryState();
    noteBuild(s, B('aaaaaaaaaaaa', null, -60), T(-10)); noteBuild(s, B('bbbbbbbbbbbb', 'aaaaaaaaaaaa', 0), T(1));
    expect(await decide(s, B('bbbbbbbbbbbb', 'aaaaaaaaaaaa', 0), ['seat-panes'], {}, P, T(31))).toEqual({ kind: 'none', why: 'outside the watch window — baseline only' });
    const f = emptyCanaryState();
    noteBuild(f, B('aaaaaaaaaaaa', null, -60), T(-10)); noteBuild(f, B('bbbbbbbbbbbb', 'aaaaaaaaaaaa', 0), T(1)); ready(f, 'aaaaaaaaaaaa', 'bbbbbbbbbbbb');
    const d = await decide(f, B('bbbbbbbbbbbb', 'aaaaaaaaaaaa', 0), ['op-gh-budget'], {}, P, T(6));
    noteRollback(f, d as Extract<typeof d, { kind: 'rollback' }>, T(6));
    expect(await decide(f, B('aaaaaaaaaaaa', 'bbbbbbbbbbbb', 6), [], { 'op-gh-budget': bad(99) }, P, T(11))).toEqual({ kind: 'none', why: 'verifying rollback (op-gh-budget still failing)' });
    const v = await decide(f, B('aaaaaaaaaaaa', 'bbbbbbbbbbbb', 6), [], { 'op-gh-budget': bad(99) }, P, T(21));
    expect(v.kind).toBe('false-rollback');
    expect(kpiOf(f, P, T(21))).toEqual({ canary_fail_to_rollback_minutes: 0, false_rollbacks: 1 });
  });
  test('state file round-trip keeps the KPI line', () => {
    const home = mkdtempSync(join(tmpdir(), 'canary-state-'));
    const s = emptyCanaryState(); noteBuild(s, B('aaaaaaaaaaaa', null, 0), T(0)); s.readings.aaaaaaaaaaaa = { 'seat-panes': ok(24) };
    writeCanaryState(home, s, { canary_fail_to_rollback_minutes: 0, false_rollbacks: 0 });
    expect(readCanaryState(home).readings).toEqual({ aaaaaaaaaaaa: { 'seat-panes': { ok: true, value: 24, detail: '24', at: '2026-11-28T14:00:00.000Z' } } });
    expect((JSON.parse(readFileSync(join(home, 'canary.json'), 'utf8')) as { kpi: unknown }).kpi).toEqual({ canary_fail_to_rollback_minutes: 0, false_rollbacks: 0 });
  });
  test('worker jobs and rollback verdict reversal keep limit and telemetry intact', () => {
    const s = emptyCanaryState();
    noteBuild(s, B('aaaaaaaaaaaa', null, -60), T(-10));
    noteBuild(s, B('bbbbbbbbbbbb', 'aaaaaaaaaaaa', 0), T(1));
    const j1 = enqueueCanaryWorkerJob(s, { action: 'rollback', sha: 'bbbbbbbbbbbb', targetSha: 'aaaaaaaaaaaa', probes: ['seat-panes'], why: 'ladder rollback' }, T(6));
    const j1Dup = enqueueCanaryWorkerJob(s, { action: 'rollback', sha: 'bbbbbbbbbbbb', targetSha: 'aaaaaaaaaaaa', probes: ['seat-panes'], why: 'dup' }, T(7));
    expect(j1Dup.id).toBe(j1.id);
    expect(s.worker?.jobs).toHaveLength(1);
    noteRollback(s, { kind: 'rollback', from: 'bbbbbbbbbbbb', to: 'aaaaaaaaaaaa', probes: ['seat-panes'] }, T(8));
    settleCanaryWorkerJob(s, j1.id, { status: 'done', resultLine: 'rolled back', incrementAttempt: true }, T(8));
    const j2 = enqueueCanaryWorkerJob(s, { action: 'restart', sha: 'cccccccccccc', targetSha: null, probes: ['fed-hands'], why: 'stale job' }, T(9));
    expect(j2.status).toBe('queued');
    const reversed = noteRollbackReversed(s, T(10), 'verdict reversed via restore-build');
    expect(reversed).toMatchObject({ from: 'bbbbbbbbbbbb', to: 'aaaaaaaaaaaa', verdict: 'reversed', reversedReason: 'verdict reversed via restore-build' });
    expect(s.sha).toBe('bbbbbbbbbbbb');
    expect(s.prevSha).toBe('aaaaaaaaaaaa');
    expect(s.origin).toBe('swap');
    expect(s.bad).toContain('bbbbbbbbbbbb');
    expect(s.worker?.jobs.find(j => j.id === j2.id)?.status).toBe('cancelled');
    const home = mkdtempSync(join(tmpdir(), 'canary-v4-'));
    writeCanaryState(home, s, { canary_fail_to_rollback_minutes: 0, false_rollbacks: 0 }, {
      budget: { limitSec: 90, usedSec: 1.2, deferred: 0 },
      threads: [{ id: 'observe', usedSec: 0.8, budgetSec: 45, lagMin: 0, done: 6, deferred: 0, over: 0 }],
      threadKpi: { observeLagMin: 0, ladderLagMin: 0, workerJobsOpen: 0, workerJobsDone: 1 },
    });
    const written = JSON.parse(readFileSync(join(home, 'canary.json'), 'utf8')) as Record<string, unknown>;
    expect(written.kpi).toEqual({ canary_fail_to_rollback_minutes: 0, false_rollbacks: 0 });
    expect(written.threadKpi).toEqual({ observeLagMin: 0, ladderLagMin: 0, workerJobsOpen: 0, workerJobsDone: 1 });
    expect(written.budget).toEqual({ limitSec: 90, usedSec: 1.2, deferred: 0 });
  });
});

describe('RAIL-CANARY-ATTRIBUTION (12-02 16:04: land-tick-age 31 min rolled healthy 2e256d71 back onto guardian-lint-refused 38525dd4)', () => {
  const readSec = 20; // the probe read bound of the shipped pack (graphs/policies/rail-canary.yaml)
  const swapped = () => { const s = emptyCanaryState(); noteBuild(s, B('aaaaaaaaaaaa', null, -60), T(-10)); noteBuild(s, B('bbbbbbbbbbbb', 'aaaaaaaaaaaa', 0), T(1)); return s; };
  const land: ProbeSpec = { id: 'land-tick-age', what: '', read: { kind: 'file', path: 'x', json: { path: null, countPresent: null, sum: null, ageOf: 'progressAt' }, maxAgeMin: null }, failIf: { over: 25 }, errorIsFail: false };
  test('① a stall that began before the install is not the new build\'s · one that began after it is', () => {
    // 16:04 read: 31 min old at +26 after the install → began at −5 (before) → not attributable
    expect(preInstallStall(land, bad(31), T(0).toISOString(), T(26).getTime())).toEqual({ since: '2026-11-28T13:55:00.000Z', swapAt: '2026-11-28T14:00:00.000Z' });
    expect(preInstallStall(land, bad(26), T(0).toISOString(), T(30).getTime())).toBeNull();
    expect(preInstallStall(land, ok(3), T(0).toISOString(), T(30).getTime())).toBeNull();
    const panes: ProbeSpec = { id: 'seat-panes', what: '', read: { kind: 'cmd', argv: ['els'], timeoutSec: readSec, json: null }, failIf: { under: 1 }, errorIsFail: false };
    expect(preInstallStall(panes, bad(0), T(0).toISOString(), T(30).getTime())).toBeNull();
  });
  test('② the ladder: a confirmed regression → restart first · re-probe after restart_settle_min · only then rollback', async () => {
    const s = swapped(); s.readings.aaaaaaaaaaaa = { 'seat-panes': ok(24) };
    const b = B('bbbbbbbbbbbb', 'aaaaaaaaaaaa', 0);
    expect(await decide(s, b, ['seat-panes'], {}, P, T(6))).toEqual({ kind: 'restart', sha: 'bbbbbbbbbbbb', probes: ['seat-panes'] });
    s.restarted.bbbbbbbbbbbb = T(6).toISOString();
    expect(await decide(s, b, ['seat-panes'], {}, P, T(9))).toEqual({ kind: 'none', why: 'Waiting 5 min to re-probe seat-panes after restart at 14:06Z' });
    expect(await decide(s, b, ['seat-panes'], {}, P, T(11))).toEqual({ kind: 'rollback', from: 'bbbbbbbbbbbb', to: 'aaaaaaaaaaaa', probes: ['seat-panes'] });
    // a regression confirmed at minute 28 still gets its re-probe after the window closes (the episode stays open)
    const late = swapped(); late.readings.aaaaaaaaaaaa = { 'seat-panes': ok(24) };
    expect((await decide(late, b, ['seat-panes'], {}, P, T(28))).kind).toBe('restart');
    late.restarted.bbbbbbbbbbbb = T(28).toISOString();
    expect((await decide(late, b, ['seat-panes'], {}, P, T(33))).kind).toBe('rollback');
  });
  test('③ never onto a build not seen healthy — a failing probe on it · rolled back from it before → no-target naming the last healthy', async () => {
    const s = swapped(); s.readings.aaaaaaaaaaaa = { 'seat-panes': ok(24), 'guardian-lint': bad(0) }; s.restarted.bbbbbbbbbbbb = T(0).toISOString();
    expect(await decide(s, B('bbbbbbbbbbbb', 'aaaaaaaaaaaa', 0), ['seat-panes'], {}, P, T(6))).toEqual({ kind: 'no-target', sha: 'bbbbbbbbbbbb', probes: ['seat-panes'],
      why: '이전 빌드 aaaaaaaaaaaa 는 캐너리가 건강하게 본 적 없는 판(실패 탐침 guardian-lint) — 마지막 건강한 판 모름' });
    const h = emptyCanaryState(); h.readings = { zzzzzzzzzzzz: { 'seat-panes': ok(24) }, aaaaaaaaaaaa: { 'seat-panes': ok(24) }, bbbbbbbbbbbb: { 'seat-panes': bad(0) } }; h.bad = ['aaaaaaaaaaaa'];
    expect([healthyBuild(h, 'zzzzzzzzzzzz'), healthyBuild(h, 'aaaaaaaaaaaa'), healthyBuild(h, 'bbbbbbbbbbbb'), healthyBuild(h, null)]).toEqual([true, false, false, false]);
    expect(lastHealthyBuild(h, ['bbbbbbbbbbbb'])).toBe('zzzzzzzzzzzz');
  });
  test('④ card-only probes never move the host · expiring overrides (expired / malformed rows ignored and listed)', async () => {
    const s = swapped(); s.readings.aaaaaaaaaaaa = { 'land-tick-age': ok(3), 'seat-panes': ok(24) };
    const b = B('bbbbbbbbbbbb', 'aaaaaaaaaaaa', 0);
    expect(await decide(s, b, ['land-tick-age'], {}, P, T(6), [], new Set(['land-tick-age']))).toEqual({ kind: 'card-only', sha: 'bbbbbbbbbbbb', probes: ['land-tick-age'], why: 'land-tick-age 은(는) 카드만(on_fail: card) — 되돌리지 않음' });
    expect(await decide(s, b, ['land-tick-age', 'seat-panes'], {}, P, T(6), [], new Set(['land-tick-age']))).toEqual({ kind: 'restart', sha: 'bbbbbbbbbbbb', probes: ['seat-panes'] });
    const text = "probes:\n  land-tick-age: { on_fail: card, until: '2026-11-29T07:00:00+09:00', why: 'HQ move' }\n  seat-panes: { on_fail: card, until: '2026-11-28T13:00:00Z' }\n  fed-hands: { on_fail: maybe, until: x }\n";
    expect(parseProbeOverrides(text, T(0))).toEqual({ active: { 'land-tick-age': { onFail: 'card', until: '2026-11-29T07:00:00+09:00', why: 'HQ move' } },
      ignored: ['seat-panes: expired 2026-11-28T13:00:00Z', 'fed-hands: needs on_fail (card|rollback) and until'] });
    expect(parseProbeOverrides(null, T(0))).toEqual({ active: {}, ignored: [] });
    expect(parseCanaryPack('schema: 1\nbuild: { file: x }\nprobes:\n  - { id: a, read: { cmd: [x], timeout_sec: 5 }, fail_if: { exit_nonzero: true }, on_fail: card }\nrollback: { cmd: [r], undo: [u] }\nsuspects: { repo: r }\n').pack!.probes[0])
      .toMatchObject({ id: 'a', failIf: { exitNonzero: true }, onFail: 'card' });
  });
  test('exit_nonzero: the exit status is the verdict · ⑤ the rollback card names its attribution', () => {
    const lint: ProbeSpec = { id: 'guardian-lint', what: '', read: { kind: 'cmd', argv: ['eln'], timeoutSec: readSec, json: null }, failIf: { exitNonzero: true }, errorIsFail: false };
    expect(judgeReading(lint, { value: 1, text: 'guardian\tok' }, undefined, 'a')).toEqual({ ok: true, value: 1, detail: 'exit 0', at: 'a' });
    expect(judgeReading(lint, { value: 0, text: 'guardian\tREFUSED\n  ✘ supervises: gate-desk twice' }, undefined, 'a')).toEqual({ ok: false, value: 0, detail: 'exit ≠ 0 · guardian\tREFUSED', at: 'a' });
    const rolledAfter = 5; // failSince +6 → rollback +11
    const card = rollbackCard({ name: '레일 캐너리', row: { from: 'bbbbbbbbbbbb', to: 'aaaaaaaaaaaa', at: T(11).toISOString(), failSince: T(6).toISOString(), probes: ['seat-panes'], minutes: rolledAfter, verdict: 'pending' },
      swapAt: T(0).toISOString(), failed: [{ id: 'seat-panes', base: ok(24), now: bad(0) }], restarts: ['els ok'], suspects: [], suspectsMax: 12, undo: 'eln self-update --rollback', holdHint: 'h', restartedAt: T(6).toISOString() });
    expect(card).toContain('  귀속: 교체 14:00Z 전 이전 빌드에서 통과 · 교체 뒤 시작한 실패 · 재기동(14:06Z) 뒤 재탐침에도 빨강');
  });
});
