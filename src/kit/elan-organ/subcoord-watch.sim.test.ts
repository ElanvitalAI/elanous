// TC-SUBCOORD-WATCH — the pure check on a sub-coordinator's own last tick (behaviour on the tick door = scenes TC-E2 · TC-E8 · TC-E9).
import { expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { loadElanLedgerPolicy, readRx } from '../elan-ledger/index.js';
import { onceFiler } from './coordinator-mail.js';
import { observeCoordinatorOrgan, prescriptionsPath } from './coordinator-observe.js';
import { firstUnanswered, judgeSub, liveSubTick, parseKpiLine, subWatchStep, type SubTick } from './subcoord-watch.js';
import { loadStageJamPolicy } from './stage-jam.js';
import { loadOrgans } from './spec.js';

const T = { lands_per_hour: 30, greens_per_hour: 10 };

test('kpi lines parse in both languages (target · 목표 · ≥ ≤)', () => {
  expect(parseKpiLine('lands_per_hour 12 /h (target ≥ 50)')).toEqual({ name: 'lands_per_hour', value: 12, op: '>=', target: 50 });
  expect(parseKpiLine('review_waiting 0 건 (목표 ≤ 0) 충족')).toEqual({ name: 'review_waiting', value: 0, op: '<=', target: 0 });
  expect(parseKpiLine('block_resolve_p50_min 94.86 분 (target ≤ 60)')?.value).toBe(94.86);
  expect(parseKpiLine('no kpi here')).toBeNull();
});

test('12-17 live: train-manager kpiOk true at 12/50 = misjudge ⊕ off-phase (phase 30)', () => {
  const r = judgeSub('TRAIN-MANAGER', { ageMin: 1, kpiOk: true, kpiLine: 'lands_per_hour 12 /h (target ≥ 50)', acted: 0 }, T, 30, 0, 2);
  expect(r.findings.map(f => f.kind)).toEqual(['misjudge', 'off-phase']);
  expect(r.facts).toEqual({ 'organ_stalled:TRAIN-MANAGER': 0, 'subcoord_silent:TRAIN-MANAGER': 0, 'subcoord_kpi_misjudge:TRAIN-MANAGER': 1, 'subcoord_target_gap:TRAIN-MANAGER': 20, 'subcoord_breached:TRAIN-MANAGER': 1 });
  expect(r.breachedIdle).toBe(true);
});

test('idle fires on the idle_ticks-th breached tick with nothing acted · a stale tick is «stalled» · no tick file = nothing', () => {
  const t = { ageMin: 2, kpiOk: false, kpiLine: 'review_waiting 4 건 (목표 ≤ 0)', acted: 0 };
  expect(judgeSub('REVIEW-LOOP', t, T, 30, 0, 2).findings.map(f => f.kind)).toEqual([]);
  expect(judgeSub('REVIEW-LOOP', t, T, 30, 1, 2).findings.map(f => f.kind)).toEqual(['idle']);
  expect(judgeSub('GATE-DESK', { ...t, ageMin: 45, kpiOk: true, kpiLine: 'pregate_waiting 1 건 (목표 ≤ 3)' }, T, 30, 0, 2).findings.map(f => f.kind)).toEqual(['stalled']);
  expect(judgeSub('RAIL-CANARY', null, T, 30, 0, 2)).toEqual({ findings: [], facts: {}, breachedIdle: false, unmeasured: [] });
});

test('event beat: an old tick with no unanswered input is not a stall · an input unanswered past cooldown + max_wait + grace is', () => {
  const base = { ageMin: 80, kpiOk: true, kpiLine: 'canary_fail_to_rollback_minutes 0 분 (목표 ≤ 10) 충족', acted: 0, cadence: 'event' as const, answerByMin: 6 };
  expect(judgeSub('RAIL-CANARY', { ...base, unansweredEventAgeMin: null }, T, 30, 0, 2, 5).findings).toEqual([]);
  expect(judgeSub('RAIL-CANARY', { ...base, unansweredEventAgeMin: 10 }, T, 30, 0, 2, 5).findings).toEqual([]);
  expect(judgeSub('RAIL-CANARY', { ...base, unansweredEventAgeMin: 14 }, T, 30, 0, 2, 5).findings).toEqual([{ kind: 'stalled', sub: 'RAIL-CANARY', ageMin: 14, beat: 'event' }]);
});

// ── review r1 (#47294) — m1 · m2 · m3 · m4 · m5 · should (temp roots only) ─────────────────────────────────────────────────────

const withRoot = async (f: (root: string) => Promise<void> | void) => {
  const root = mkdtempSync(join(tmpdir(), 'subcoord-watch-'));
  try { await f(root); } finally { rmSync(root, { recursive: true, force: true }); }
};
const tcSpec = () => loadOrgans().flatMap(o => (o.spec && o.spec.id === 'tc' ? [o.spec] : []))[0]!;

test('r1 m5: a stale / unknown-age tick is unmeasured for misjudge (no cell) · the same line on a fresh tick is a misjudge', () => {
  const line = 'lands_per_hour 12 /h (target ≥ 30)';
  const stale = judgeSub('TRAIN-MANAGER', { ageMin: 45, kpiOk: true, kpiLine: line, acted: 0 }, T, 30, 0, 2);
  expect(stale.findings.map(f => f.kind)).toEqual(['stalled']);
  expect(stale.facts['subcoord_kpi_misjudge:TRAIN-MANAGER']).toBeUndefined();
  const unknown = judgeSub('TRAIN-MANAGER', { ageMin: null, kpiOk: true, kpiLine: line, acted: 0 }, T, 30, 0, 2);
  expect(unknown.findings.map(f => f.kind)).not.toContain('misjudge');
  expect(judgeSub('TRAIN-MANAGER', { ageMin: 2, kpiOk: true, kpiLine: line, acted: 0 }, T, 30, 0, 2).findings.map(f => f.kind)).toEqual(['misjudge']);
});

test('r1 m3: the first unanswered event is kept — an input changing every 3 min (promise 6 + grace 5) is a stall at 11 min, not never', () => {
  const lastTick = 0; let mark: ReturnType<typeof firstUnanswered> | undefined = undefined;
  const ages: number[] = [];
  for (let m = 3; m <= 15; m += 3) {
    mark = firstUnanswered(mark ?? undefined, lastTick, m * 60_000);   // the input file was rewritten at minute m
    ages.push((m * 60_000 - mark!.firstMs) / 60_000);
  }
  expect(ages).toEqual([0, 3, 6, 9, 12]);   // measured from the first event (3 min) — the newest mtime would have said 0 every time
  expect(firstUnanswered(mark ?? undefined, 20 * 60_000, 15 * 60_000)).toBeNull();   // the sub ticked after it → answered
});

test('r1 m3 ⊕ m4 (live reader): input rewritten every 3 min with no answer → stalled · no last-tick file ⊕ an old input → stalled', async () => withRoot(root => {
  const repo = join(root, 'repo'); const state = join(root, 'state');
  mkdirSync(join(repo, 'graphs', 'loop-agents', 'sim-event-sub'), { recursive: true });
  writeFileSync(join(repo, 'graphs', 'loop-agents', 'sim-event-sub', 'agent.yaml'),
    'wake:\n  trigger:\n    condition:\n      predicate: {"kind":"state-changed","parts":[{"file":"{stateRoot}/inputs/install.json"}]}\n      cooldown_min: 1\n      max_wait_min: 5\n');
  const input = join(state, 'inputs', 'install.json'); mkdirSync(dirname(input), { recursive: true });
  const marks = join(state, 'elan', 'organs', 'tc', 'subcoord-events.json');
  const t0 = Date.parse('2026-12-17T05:00:00.000Z');
  // m3: the sub ticked at t0; the input changes at +3 · +6 · +9 · +12 · +15 min and the sub never answers
  mkdirSync(join(state, 'loop-agents', 'sim-event-sub'), { recursive: true });
  writeFileSync(join(state, 'loop-agents', 'sim-event-sub', 'last-tick.json'), JSON.stringify({ at: new Date(t0).toISOString(), kpiOk: true, kpiLine: 'canary_fail_to_rollback_minutes 0 분 (목표 ≤ 10)', acted: 0 }));
  const kinds: string[][] = [];
  for (let m = 3; m <= 15; m += 3) {
    writeFileSync(input, `{"v":${m}}`); utimesSync(input, new Date(t0 + m * 60_000), new Date(t0 + m * 60_000));
    const t = liveSubTick(state, 'SIM-EVENT-SUB', new Date(t0 + m * 60_000 + 30_000), undefined, { marks, repoRoot: repo })!;
    kinds.push(judgeSub('SIM-EVENT-SUB', t, T, 30, 0, 2, 5).findings.map(f => f.kind));
  }
  // first event +3 · at +15.5 it waited 12.5 ≥ 6 + 5 → stalled (the newest mtime would say 0.5 min every read — never stalled)
  expect(kinds).toEqual([[], [], [], [], ['stalled']]);
  // m4: no last-tick file at all, an input 20 min old → the reader still returns the liveness evidence → stalled
  rmSync(join(state, 'loop-agents', 'sim-event-sub', 'last-tick.json'));
  rmSync(marks, { force: true });
  utimesSync(input, new Date(t0), new Date(t0));
  const none = liveSubTick(state, 'SIM-EVENT-SUB', new Date(t0 + 20 * 60_000), undefined, { marks, repoRoot: repo });
  expect(none?.tick).toBe('absent');
  expect(judgeSub('SIM-EVENT-SUB', none, T, 30, 0, 2, 5).findings.map(f => f.kind)).toEqual(['stalled']);
  // m4: an unreadable tick file is the same (KPI unmeasured · liveness judged)
  writeFileSync(join(state, 'loop-agents', 'sim-event-sub', 'last-tick.json'), '{torn');
  const torn = liveSubTick(state, 'SIM-EVENT-SUB', new Date(t0 + 20 * 60_000), undefined, { marks, repoRoot: repo });
  expect([torn?.tick, torn?.kpiOk, judgeSub('SIM-EVENT-SUB', torn, T, 30, 0, 2, 5).findings.map(f => f.kind)]).toEqual(['unreadable', null, ['stalled']]);
  // the marks file is there but cannot be read: this read judges without it and leaves the other subs' marks alone
  const kept = JSON.stringify({ OTHER: { lastTickMs: null, firstMs: t0 } }); writeFileSync(marks, kept);
  const real = fs.readFileSync; // the read itself refuses, so the scene holds for root too
  const denied = spyOn(fs, 'readFileSync').mockImplementation(((p: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
    if (p === marks) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    return (real as (...a: unknown[]) => unknown)(p, ...rest);
  }) as typeof fs.readFileSync);
  try {
    liveSubTick(state, 'SIM-EVENT-SUB', new Date(t0 + 20 * 60_000), undefined, { marks, repoRoot: repo });
    expect(denied.mock.calls.filter(c => c[0] === marks)).toHaveLength(1);
  } finally { denied.mockRestore(); }
  expect(readFileSync(marks, 'utf8')).toBe(kept);
  // a clock sub with no tick file: no tick of its own to be late against (a body never installed here) — nothing to judge
  expect(liveSubTick(state, 'SIM-CLOCK-SUB', new Date(t0), () => false, { marks, repoRoot: repo })).toBeNull();
}));

test('r1 m2: work held back by the per-tick cap is kept and published next tick even after the finding cleared (lost 0)', async () => withRoot(root => {
  const policy = loadStageJamPolicy('tc')!; const rxFile = prescriptionsPath(root, 'tc');
  const filed: string[] = [];
  const mail = { unread: () => [], reply: () => {}, ack: () => {}, notify: () => true, fileGoal: (cell: string) => { filed.push(cell); return cell; } };
  const at = (min: number) => new Date(Date.parse('2026-12-17T05:30:00.000Z') + min * 60_000);
  const step = (ticks: Record<string, SubTick | null>, now: Date) => subWatchStep({ spec: tcSpec(), now, rxFile, policy, ticks, targets: T, ledger: loadElanLedgerPolicy(), mail, link: () => ({ deputy: null, up: null }) })!;
  // E2 shape: two subs judging against copied targets → 2 Rx ⊕ 2 cells = 4 > per_tick_max 3
  const first = step({ 'TRAIN-MANAGER': { ageMin: 2, kpiOk: false, kpiLine: 'lands_per_hour 12 /h (target ≥ 50)', acted: 1 }, 'JUDGE-BUTLER': { ageMin: 4, kpiOk: false, kpiLine: 'greens_per_hour 6 /h (target ≥ 20)', acted: 2 } }, at(0));
  expect([first.rows.length + first.cells.length, first.deferred]).toEqual([3, 1]);
  // next tick: both aligned to the phase — the finding is gone, the held-back cell is still filed
  const second = step({ 'TRAIN-MANAGER': { ageMin: 1, kpiOk: false, kpiLine: 'lands_per_hour 12 /h (target ≥ 30)', acted: 1 }, 'JUDGE-BUTLER': { ageMin: 3, kpiOk: false, kpiLine: 'greens_per_hour 6 /h (target ≥ 10)', acted: 2 } }, at(10));
  expect([second.cells.length, second.deferred]).toEqual([1, 0]);
  expect(filed.sort()).toEqual(['TC-SUBTARGET-PHASE-JUDGE-BUTLER', 'TC-SUBTARGET-PHASE-TRAIN-MANAGER']);
  expect(JSON.parse(readFileSync(join(dirname(rxFile), 'subcoord-watch.json'), 'utf8')).carry).toEqual([]);
}));

test('r1 m1: the doctor says 0 while the watch finds the sub silent → the row stays open · verified only after the sub ticks again', async () => withRoot(async root => {
  const facts = { 'organ_stalled:GATE-DESK': 0, 'subcoord_silent:GATE-DESK': 0, greens_per_hour: 10, judge_queue_median_wait: 10 };
  const silent: SubTick = { ageMin: 50, kpiOk: true, kpiLine: 'pregate_waiting 1 건 (목표 ≤ 3)', acted: 0 };
  const run = (min: number, t: SubTick) => observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: new Date(Date.parse('2026-12-17T05:00:00.000Z') + min * 60_000),
    actPort: false, mail: { unread: () => [], reply: () => {}, ack: () => {}, notify: () => true },
    stageFacts: () => ({ facts, ageMin: 1 }), stageTargets: () => T, subTicks: () => ({ 'GATE-DESK': t }) });
  const row = () => readRx(prescriptionsPath(root, 'tc')).find(r => r.id.includes(':subcoord:stalled:GATE-DESK'));
  await run(0, silent);
  expect(row()?.status).toBe('open');
  await run(10, { ...silent, ageMin: 60 });          // still silent by the watch's rule — the doctor's 0 does not verify it
  expect(row()?.status).toBe('open');
  await run(20, { ...silent, ageMin: 1, acted: 1 });  // the sub ticked → verified
  expect(row()?.status).toBe('verified');
}));

test('should (TEST-HOME-ISOLATION): a watch tick on a temp root writes nothing outside it', async () => withRoot(async root => {
  const home = process.env.HOME ?? '';
  const marker = join(home, '.elanous', 'elan', 'organs', 'tc', 'subcoord-watch.json');
  const before = (() => { try { return readFileSync(marker, 'utf8'); } catch { return null; } })();
  await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: new Date('2026-12-17T05:00:00.000Z'), actPort: false,
    mail: { unread: () => [], reply: () => {}, ack: () => {}, notify: () => true, fileGoal: c => c },
    stageFacts: () => ({ facts: { greens_per_hour: 10 }, ageMin: 1 }), stageTargets: () => T,
    subTicks: () => ({ 'TRAIN-MANAGER': { ageMin: 2, kpiOk: true, kpiLine: 'lands_per_hour 12 /h (target ≥ 50)', acted: 0 } }) });
  expect(readFileSync(join(root, 'elan', 'organs', 'tc', 'subcoord-watch.json'), 'utf8').length).toBeGreaterThan(0);
  expect((() => { try { return readFileSync(marker, 'utf8'); } catch { return null; } })()).toBe(before);
}));

// ── review r1b (#47294) — m-b · m-c · m-d · m-e · m-f (m-a = coordinator-observe.sim.test «r1b m-a») ─────────────────────────────

test('r1b m-b: acts unknown → idle unmeasured (no idle count · no idle Rx) · a malformed acted reads as unknown, never 0', async () => withRoot(root => {
  const t: SubTick = { ageMin: 2, kpiOk: false, kpiLine: 'review_waiting 4 건 (목표 ≤ 0)', acted: null };
  for (const run of [0, 1, 5]) {
    const r = judgeSub('REVIEW-LOOP', t, T, 30, run, 2);
    expect([r.findings.map(f => f.kind), r.breachedIdle, r.unmeasured]).toEqual([[], false, ['acted:REVIEW-LOOP']]);
  }
  mkdirSync(join(root, 'loop-agents', 'review-loop'), { recursive: true });
  for (const [acted, want] of [['x', null], [-1, null], [1.5, null], [undefined, null], [[1, 2], 2], [0, 0]] as const) {
    writeFileSync(join(root, 'loop-agents', 'review-loop', 'last-tick.json'), JSON.stringify({ at: new Date().toISOString(), kpiOk: false, kpiLine: 'review_waiting 4 건 (목표 ≤ 0)', ...(acted === undefined ? {} : { acted }) }));
    expect(liveSubTick(root, 'REVIEW-LOOP', new Date(), () => true, { repoRoot: root })?.acted).toEqual(want);
  }
}));

test('r1b m-c: a fresh tick with kpiOk null gives no misjudge fact (unmeasured) — never a 0 that verifies a misjudge row', () => {
  const r = judgeSub('TRAIN-MANAGER', { ageMin: 2, kpiOk: null, kpiLine: 'lands_per_hour 12 /h (target ≥ 30)', acted: 1 }, T, 30, 0, 2);
  expect(r.facts['subcoord_kpi_misjudge:TRAIN-MANAGER']).toBeUndefined();
  expect(r.unmeasured).toEqual(['kpiOk:TRAIN-MANAGER']);
  expect(r.findings).toEqual([]);
});

test('r1b m-d: a stale / unknown-age tick → off-phase 0 · idle 0 · no verify fact (target gap · breached · misjudge)', () => {
  const line = 'lands_per_hour 12 /h (target ≥ 50)';   // off-phase (phase 30) ⊕ breached ⊕ acted 0
  for (const ageMin of [45, null]) {
    const r = judgeSub('TRAIN-MANAGER', { ageMin, kpiOk: false, kpiLine: line, acted: 0 }, T, 30, 9, 2);
    expect(r.findings.map(f => f.kind)).toEqual(ageMin === null ? [] : ['stalled']);
    expect(Object.keys(r.facts).filter(k => /target_gap|breached|misjudge/u.test(k))).toEqual([]);
    expect([r.breachedIdle, r.unmeasured]).toEqual([false, ['kpi:TRAIN-MANAGER']]);
  }
  // the same line on a fresh tick: off-phase ⊕ idle (run 1 + 1 ≥ 2) with their facts
  const fresh = judgeSub('TRAIN-MANAGER', { ageMin: 2, kpiOk: false, kpiLine: line, acted: 0 }, T, 30, 1, 2);
  expect(fresh.findings.map(f => f.kind)).toEqual(['off-phase', 'idle']);
  expect([fresh.facts['subcoord_target_gap:TRAIN-MANAGER'], fresh.facts['subcoord_breached:TRAIN-MANAGER']]).toEqual([20, 1]);
});

test('r1b m-e: no cell door / a refusing door keeps the cell carried — it leaves the carry only on the tick it is filed (finding gone meanwhile)', async () => withRoot(root => {
  const policy = loadStageJamPolicy('tc')!; const rxFile = prescriptionsPath(root, 'tc');
  let door: 'none' | 'refuse' | 'ok' = 'none'; const filed: string[] = [];
  const mail = () => ({ unread: () => [], reply: () => {}, ack: () => {}, notify: () => true,
    ...(door === 'none' ? {} : { fileGoal: (cell: string) => (door === 'ok' ? (filed.push(cell), cell) : null) }) });
  const at = (min: number) => new Date(Date.parse('2026-12-17T05:30:00.000Z') + min * 60_000);
  const step = (ticks: Record<string, SubTick | null>, now: Date) => subWatchStep({ spec: tcSpec(), now, rxFile, policy, ticks, targets: T, ledger: loadElanLedgerPolicy(), mail: mail(), link: () => ({ deputy: null, up: null }) })!;
  const carry = () => (JSON.parse(readFileSync(join(dirname(rxFile), 'subcoord-watch.json'), 'utf8')).carry as Array<{ cellId?: string }>).map(c => c.cellId ?? '');
  const misjudged = { 'TRAIN-MANAGER': { ageMin: 2, kpiOk: true, kpiLine: 'lands_per_hour 12 /h (target ≥ 30)', acted: 1 } };
  const healed = { 'TRAIN-MANAGER': { ageMin: 2, kpiOk: false, kpiLine: 'lands_per_hour 12 /h (target ≥ 30)', acted: 1 } };
  step(misjudged, at(0));                       // no door → carried
  expect(carry()).toEqual(['TC-SUBKPI-MISJUDGE-TRAIN-MANAGER']);
  door = 'refuse'; step(healed, at(10));        // the finding is gone · the door refuses → still carried
  expect(carry()).toEqual(['TC-SUBKPI-MISJUDGE-TRAIN-MANAGER']);
  door = 'ok'; const ok = step(healed, at(20)); // filed → out of the carry
  expect([ok.cells, carry(), filed]).toEqual([['TC-SUBKPI-MISJUDGE-TRAIN-MANAGER'], [], ['TC-SUBKPI-MISJUDGE-TRAIN-MANAGER']]);
}));

test('TC-TICK-FILES-A-CELL-ONCE: a cell already on a board leaves the carry unfiled · a spent filing budget defers the rest to the next tick', async () => withRoot(root => {
  const policy = loadStageJamPolicy('tc')!; const rxFile = prescriptionsPath(root, 'tc');
  let clock = 0; const filed: string[] = []; const slow = 70_000;
  const ports = () => ({ unread: () => [], reply: () => {}, ack: () => {}, notify: () => true,
    ...onceFiler({ onBoard: cell => cell.endsWith('BRD'), budgetMs: 2 * slow - 1, clock: () => clock, file: cell => { clock += slow; filed.push(cell); return cell; } }) }); // 출처: #52084 room for two of the four
  const wrong = { ageMin: 2, kpiOk: true, kpiLine: 'lands_per_hour 12 /h (target ≥ 30)', acted: 1 };
  const step = (min: number) => subWatchStep({ spec: tcSpec(), now: new Date(Date.parse('2026-12-23T02:50:00.000Z') + min * 60_000), rxFile, policy: { ...policy, subcoords: { ...policy.subcoords!, perTickMax: 9 } },
    ticks: { BRD: wrong, DSP: wrong, 'TRAIN-MANAGER': wrong, 'GATE-DESK': wrong }, targets: T, ledger: loadElanLedgerPolicy(), mail: ports(), link: () => ({ deputy: null, up: null }) })!;
  const kpi = (cells: readonly string[]) => cells.filter(c => c.startsWith('TC-SUBKPI-MISJUDGE-')).map(c => c.slice('TC-SUBKPI-MISJUDGE-'.length));
  for (let t = 0; t < 4; t++) { const before = filed.length; step(t * 10); expect(filed.length - before).toBeLessThanOrEqual(2); } // 출처: #52084 two fit in the budget
  expect(kpi(filed).sort()).toEqual(['DSP', 'GATE-DESK', 'TRAIN-MANAGER']); // each once, BRD never: it was on the board
  expect(JSON.parse(readFileSync(join(dirname(rxFile), 'subcoord-watch.json'), 'utf8')).carry).toEqual([]);
}));

test('r1b m-f: a wake the port refuses (false · throws) is re-sent each tick until taken · delivered once (duplicates 0)', async () => withRoot(root => {
  const policy = loadStageJamPolicy('tc')!; const rxFile = prescriptionsPath(root, 'tc');
  let port: 'false' | 'throw' | 'ok' = 'false'; const delivered = new Map<string, number>(); let calls = 0;
  const notify = (_to: string, _from: string, _body: string, key: string): boolean => {
    calls += 1;
    if (port === 'false') return false;
    if (port === 'throw') throw new Error('store locked');
    delivered.set(key, (delivered.get(key) ?? 0) + 1); return true;
  };
  const mail = { unread: () => [], reply: () => {}, ack: () => {}, notify, fileGoal: (c: string) => c };
  const at = (min: number) => new Date(Date.parse('2026-12-17T05:30:00.000Z') + min * 60_000);
  const step = (now: Date) => subWatchStep({ spec: tcSpec(), now, rxFile, policy, targets: T, ledger: loadElanLedgerPolicy(), mail, link: () => ({ deputy: null, up: null }),
    ticks: { 'REVIEW-LOOP': { ageMin: 2, kpiOk: false, kpiLine: 'review_waiting 4 건 (목표 ≤ 0)', acted: 0 } } })!;
  step(at(0));                                 // idle run 1 — no row yet
  const first = step(at(10));                  // idle row written · the port says false
  expect([first.rows.length, first.unsent]).toEqual([1, 1]);
  port = 'throw'; expect(step(at(20)).unsent).toBe(1);
  port = 'ok'; const ok = step(at(30));
  expect([ok.unsent, [...delivered.values()]]).toEqual([undefined, [1]]);
  step(at(40));                                // nothing left to send
  expect([...delivered.values()]).toEqual([1]);
  expect(calls).toBe(3);
}));

test('r1c (#47294): «breached·acted 0 → unmeasured → breached·acted 0» prescribes 0 · two confirmed ticks in a row still prescribe 1', async () => withRoot(root => {
  const policy = loadStageJamPolicy('tc')!; const rxFile = prescriptionsPath(root, 'tc');
  const mail = { unread: () => [], reply: () => {}, ack: () => {}, notify: () => true, fileGoal: (c: string) => c };
  const at = (min: number) => new Date(Date.parse('2026-12-17T06:00:00.000Z') + min * 60_000);
  const step = (t: SubTick, now: Date) => subWatchStep({ spec: tcSpec(), now, rxFile, policy, targets: T, ledger: loadElanLedgerPolicy(), mail, link: () => ({ deputy: null, up: null }), ticks: { 'REVIEW-LOOP': t } })!;
  const idle: SubTick = { ageMin: 2, kpiOk: false, kpiLine: 'review_waiting 4 건 (목표 ≤ 0)', acted: 0 };
  const idleRows = () => readRx(rxFile).filter(r => r.id.includes(':subcoord:idle:REVIEW-LOOP@')).length;
  for (const [i, t] of [idle, { ...idle, acted: null }, idle, { ...idle, ageMin: 45 }, idle].entries()) step(t, at(i * 10));
  expect(idleRows()).toBe(0);
  step(idle, at(50));   // the second confirmed breached·0 tick in a row
  expect(idleRows()).toBe(1);
}));
