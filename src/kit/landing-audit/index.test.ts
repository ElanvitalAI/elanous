import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { heldBack, settleActs } from './doors.js';
import { landRepairPlan } from '../elan-organ/rx-levers-bodies.js';
import { readRepairWake } from '../smart-merge/repair-lane.js';
import { actResultOf, auditLanding, consecutiveDoorFailures, loadAuditPolicy, refusalRows } from './index.js';
import { observeLedgerReceivers, runAudit } from './live.js';

const NOW = Date.parse('2026-12-09T00:30:00Z');
const at = (min: number) => new Date(NOW - min * 60_000).toISOString();
const base = { prev: [], nowMs: NOW, policy: loadAuditPolicy(), upOf: (a: string) => (a === 'OP' ? null : a === 'COS' ? 'OP' : 'COS'), tickAgeMin: () => 1 };

test('a shard red on every host is the build red, not host-only; green elsewhere makes it host-only (one quarantine per host)', () => {
  const train = [
    { at: at(5), event: 'train.shard', shard: 'tsc', host: 'h1', verdict: 'red', commit: 'c1' },
    { at: at(4), event: 'train.shard', shard: 'tsc', host: 'h2', verdict: 'red', commit: 'c1' },
    { at: at(3), event: 'train.shard', shard: 'tsc', host: 'h3', verdict: 'red', commit: 'c2' },
    { at: at(3), event: 'train.shard', shard: 'tsc', host: 'h3', verdict: 'red', commit: 'c3' },
    { at: at(2), event: 'train.shard', shard: 'tsc', host: 'h1', verdict: 'green', commit: 'c2' },
    { at: at(2), event: 'train.shard', shard: 'tsc', host: 'h1', verdict: 'green', commit: 'c3' },
  ];
  const rows = refusalRows(train, [], NOW - 3_600_000, NOW + 1);
  expect(rows.map(r => [r.cls, r.host, r.shardRed])).toEqual([['shard-red', null, false], ['shard-red', null, false], [null, 'h3', true], [null, 'h3', true]]);
  const a = auditLanding({ ...base, rows });
  expect(a.acts.filter(x => x.act === 'quarantine-request').map(x => x.host)).toEqual(['h3']);
});

test('a first class with no rule is a missing organ: one escalation to the think layer, no act', () => {
  const ledger = Array.from({ length: 4 }, (_, k) => ({ at: at(k + 1), event: 'decision', action: 'refuse', cls: 'brand-new-reason', pr: k + 1, head: 'h', why: 'x' }));
  const a = auditLanding({ ...base, rows: refusalRows([], ledger, NOW - 3_600_000, NOW + 1) });
  expect(a.first).toEqual({ class: 'other:brand-new-reason', count: 4, owner: 'OP', step: 0 });
  expect(a.escalate?.to).toBe('OP');
  expect(a.acts).toEqual([]);
});

// REVIEW-HOLD-PARK-DEDUPE (12-10 02:24Z live row): #44321 · #44630 re-parked every hold backoff on the same review-fail head →
// «review-hold 4 · prs [44321,44630]» ranked #1. One PR on one head is one refusal; a new head is a new one.
test('the same PR re-parked on the same head counts once per class · a new head counts again · rows keeps the raw total', () => {
  const why = 'review hold (queued): review fail by terra on this head — blocks until a new PR-own diff clears (or a CROWN/OP waiver)';
  const A = 'c07734a7281896d486464e062bee846cb2fc164e'; const B = 'be5647b9f4937cd9eaf2585fcaad476bc4a79bd0';
  const train = [50, 40, 30, 20].flatMap(min => [
    { at: at(min), event: 'train.parked', pr: 44321, head: A, why },
    { at: at(min), event: 'train.parked', pr: 44630, head: B, why },
  ]);
  train.push({ at: at(5), event: 'train.parked', pr: 44321, head: '03a7584ef1af4'.padEnd(40, '0'), why });
  // two other PRs refused 4× each on one head: 8 rows, 2 refusals — they no longer outrank three held PR@heads
  const ledger = [1, 2, 3, 4].flatMap(k => [43001, 43002].map(pr => ({ at: at(k), event: 'decision', action: 'refuse', cls: 'brand-new-reason', pr, head: 'h', why: 'x' })));
  const a = auditLanding({ ...base, rows: refusalRows(train, ledger, NOW - 3_600_000, NOW + 1) });
  expect(a.top.find(t => t.id === 'review-hold')).toMatchObject({ count: 3, rows: 9, prs: [44321, 44630] });
  expect(a.top.find(t => t.id === 'other:brand-new-reason')).toMatchObject({ count: 2, rows: 8 });
  expect(a.first).toMatchObject({ class: 'review-hold', count: 3 });
});

// OP-ELAN-LANDING-AUDITOR-2 — the 12-09 03:08Z first live row: build-red 24 with `prs: []` · COS/OP «unobserved» · verify null.
const red = (min: number, commit: string, host: string, detail = '') => ({ at: at(min), event: 'train.shard', shard: 'ratchet', host, verdict: 'red', commit, detail });

test('build-red is attributed to cars: one car · classify culprit · detail names a car · else «unattributed» out loud', () => {
  const train = [
    { at: at(200), event: 'train.build', commit: 'c1'.padEnd(40, '1'), cars: [44531] },
    { at: at(50), event: 'train.build', commit: 'c2'.padEnd(40, '2'), cars: [101, 102, 103] },
    { at: at(40), event: 'train.classify', pr: 102, choice: 'culprit' },
    { at: at(50), event: 'train.build', commit: 'c3'.padEnd(40, '3'), cars: [201, 202] },
    { at: at(50), event: 'train.build', commit: 'c4'.padEnd(40, '4'), cars: [301, 302] },
    { at: at(50), event: 'train.check', verdict: 'red', cars: [401, 402], detail: 'ratchet@h1=red · RATCHET_PREFLIGHT head=c6c6c6c6c6c6 integ=x' },
    red(30, 'c1'.padEnd(40, '1'), 'h1'), red(29, 'c1'.padEnd(40, '1'), 'h2'),
    red(28, 'c2'.padEnd(40, '2'), 'h1'),
    red(27, 'c3'.padEnd(40, '3'), 'h1', 'log=~/.cache/op-enqueue-ratchet/logs/202-7a78d9'),
    red(26, 'c4'.padEnd(40, '4'), 'h1', 'RATCHET_TEST error: script exited with code 1'),
    red(25, 'c5'.padEnd(40, '5'), 'h1'),
    red(24, 'c6c6c6c6c6c6'.padEnd(40, '6'), 'h1'),
  ];
  const a = auditLanding({ ...base, rows: refusalRows(train, [], NOW - 3_600_000, NOW + 1) });
  const b = a.top.find(t => t.id === 'build-red')!;
  expect(b.count).toBe(7);
  expect(b.prs).toEqual([101, 102, 103, 201, 202, 301, 302, 401, 402, 44531]);
  expect(b.trains!.map(t => [t.commit.slice(0, 2), t.culprit, t.by, t.reds])).toEqual([
    ['c1', 44531, 'single-car', 2], ['c2', 102, 'classify', 1], ['c3', 202, 'detail', 1], ['c4', 'unattributed', null, 1],
    ['c5', 'unattributed', 'no-build-row', 1], ['c6', 'unattributed', null, 1],
  ]);
});

test('verify compares this row\'s #1 with the previous #1 (reduced) · the first row has prev null, not verify null', () => {
  const train = [{ at: at(100), event: 'train.build', commit: 'c1', cars: [7] }, ...Array.from({ length: 10 }, (_, k) => red(k + 1, 'c1', `h${k}`))];
  const rows = refusalRows(train, [], NOW - 3_600_000, NOW + 1);
  expect(auditLanding({ ...base, rows }).verify).toMatchObject({ prev: null, now: { class: 'build-red', count: 10 }, reduced: null });
  const prev = [{ ...auditLanding({ ...base, rows }), first: { class: 'build-red', count: 24, owner: 'TRAIN-MANAGER', step: 0 } }];
  expect(auditLanding({ ...base, rows, prev }).verify).toMatchObject({ prev: { class: 'build-red', count: 24 }, now: { class: 'build-red', count: 10 }, reduced: true, cleared: true });
});

test('the previous owner did not consume (no row on a prescribed PR since) → its share goes to RUN-DOCTOR · notice to COS', () => {
  const ledger = (pr: number, min: number) => ({ at: at(min), event: 'decision', action: 'refuse', cls: 'decide-budget', pr, head: 'h'.repeat(40), why: 'decide budget' });
  const rows = refusalRows([], [ledger(10, 5), ledger(11, 4)], NOW - 3_600_000, NOW + 1);
  const prevRow = auditLanding({ ...base, nowMs: NOW - 3_600_000, rows: refusalRows([], [[10, 65], [20, 64], [21, 63], [22, 62]].map(([pr, m]) => ledger(pr!, m!)), NOW - 7_200_000, NOW - 3_600_000 + 1) });
  expect(prevRow.acts.map(x => [x.owner, x.pr])).toEqual([['TRAIN-MANAGER', 10], ['TRAIN-MANAGER', 20], ['TRAIN-MANAGER', 21]]);
  prevRow.acts[0]!.rc = 0;
  const stale = auditLanding({ ...base, rows, prev: [prevRow], actedPrs: new Set([99]) });
  expect(stale.consumed).toMatchObject({ owner: 'TRAIN-MANAGER', consumed: false });
  expect(stale.receivers['TRAIN-MANAGER']).toBe('no-consume');
  expect(stale.succession.some(x => x.from === 'TRAIN-MANAGER' && x.to === 'RUN-DOCTOR' && x.argv.includes('RUN-DOCTOR'))).toBe(true);
  expect(stale.notices).toEqual([{ to: 'COS', why: expect.stringContaining('did not consume') }]);
  expect(stale.acts.map(x => [x.owner, x.pr])).toEqual([['RUN-DOCTOR', 11]]); // #10 at that head was already acted on
  const took = auditLanding({ ...base, rows, prev: [prevRow], actedPrs: new Set([10]) });
  expect(took.consumed?.consumed).toBe(true);
  expect(took.acts.every(x => x.owner === 'TRAIN-MANAGER')).toBe(true);
  expect(took.notices).toEqual([]);
});

test('live: COS through steward-mail tick time · OP not-landed without ceo ticks (never «unobserved») · build-red carries cars', () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-audit-live-'));
  try {
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    const train = [{ at: at(80), event: 'train.build', commit: 'c1', cars: [44531, 44532] }, red(10, 'c1', 'h1'), red(9, 'c1', 'h2')];
    writeFileSync(join(root, 'land-graph', 'train.jsonl'), train.map(r => JSON.stringify(r)).join('\n') + '\n');
    mkdirSync(join(root, 'cos'), { recursive: true });
    writeFileSync(join(root, 'cos', 'intake.jsonl'), JSON.stringify({ id: 'i1', at: NOW - 5 * 60_000, decidedAt: NOW - 5 * 60_000, decision: 'direct', owner: 'TRAIN-MANAGER' }) + '\n');
    mkdirSync(join(root, 'loop-agents', 'steward-mail'), { recursive: true });
    writeFileSync(join(root, 'loop-agents', 'steward-mail', 'last-tick.json'), JSON.stringify({ at: new Date(NOW - 5 * 60_000).toISOString() }));
    const a = runAudit({ stateRoot: root, nowMs: NOW, run: null });
    if ('reason' in a) throw new Error(a.reason);
    expect(a.receivers.COS).toBe('up');
    expect(a.receivers.OP).toBe('not-landed');
    expect(a.observed?.COS).toMatchObject({ state: 'up', ageMin: 5, prescription: true });
    expect(a.top[0]).toMatchObject({ id: 'build-red', count: 2, prs: [44531, 44532], trains: [{ culprit: 'unattributed', cars: [44531, 44532] }] });
    expect([a.receivers.COS, a.receivers.OP]).not.toContain('unobserved');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('live: COS liveness reads steward-mail tick time rather than intake.jsonl last line', () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-audit-cos-tick-'));
  try {
    mkdirSync(join(root, 'cos'), { recursive: true });
    mkdirSync(join(root, 'loop-agents', 'steward-mail'), { recursive: true });
    writeFileSync(join(root, 'cos', 'intake.jsonl'), JSON.stringify({ id: 'i1', at: NOW - 180 * 60_000, decidedAt: NOW - 180 * 60_000, decision: 'direct', owner: 'TRAIN-MANAGER' }) + '\n');
    writeFileSync(join(root, 'loop-agents', 'steward-mail', 'last-tick.json'), JSON.stringify({ at: new Date(NOW - 3 * 60_000).toISOString() }));
    expect(observeLedgerReceivers(root, NOW, 60, 1 << 20).COS).toEqual({ state: 'up', ledger: 'cos/intake.jsonl', ageMin: 3, prescription: false });
    writeFileSync(join(root, 'cos', 'intake.jsonl'), JSON.stringify({ id: 'i2', at: NOW - 1 * 60_000, decidedAt: NOW - 1 * 60_000, decision: 'direct', owner: 'TRAIN-MANAGER' }) + '\n');
    writeFileSync(join(root, 'loop-agents', 'steward-mail', 'last-tick.json'), JSON.stringify({ at: new Date(NOW - 95 * 60_000).toISOString() }));
    expect(observeLedgerReceivers(root, NOW, 60, 1 << 20).COS).toEqual({ state: 'down', ledger: 'cos/intake.jsonl', ageMin: 95, prescription: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// Scene (12-10 12:20 KST): intake.jsonl silent 141 min (no incident routed to OP) while COS mailed digests and cos-capacity beat every
// minute — the audit read «COS is down (tick file stale)» and handed review-hold away from COS. A quiet intake with a live heartbeat is up;
// both stale is still down; the prescription still comes from routed intake rows only.
test('live: a quiet COS intake with a fresh capacity heartbeat is up · both stale is down', () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-audit-cos-beat-'));
  try {
    mkdirSync(join(root, 'cos'), { recursive: true });
    writeFileSync(join(root, 'cos', 'intake.jsonl'), JSON.stringify({ id: 'i1', at: NOW - 141 * 60_000, decidedAt: NOW - 141 * 60_000, decision: 'direct', owner: 'TRAIN-MANAGER' }) + '\n');
    const beat = join(root, 'cos', 'inspection.json');
    writeFileSync(beat, '{"missing":0}');
    utimesSync(beat, new Date(NOW - 4 * 60_000), new Date(NOW - 4 * 60_000));
    expect(observeLedgerReceivers(root, NOW, 60, 1 << 20).COS).toEqual({ state: 'up', ledger: 'cos/intake.jsonl', ageMin: 4, prescription: false });
    utimesSync(beat, new Date(NOW - 90 * 60_000), new Date(NOW - 90 * 60_000));
    expect(observeLedgerReceivers(root, NOW, 60, 1 << 20).COS).toMatchObject({ state: 'down', ageMin: 90, prescription: false });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('live: valid steward-mail tick takes precedence over a newer cos/inspection.json', () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-audit-cos-tick-priority-'));
  try {
    mkdirSync(join(root, 'cos'), { recursive: true });
    mkdirSync(join(root, 'loop-agents', 'steward-mail'), { recursive: true });
    writeFileSync(join(root, 'loop-agents', 'steward-mail', 'last-tick.json'), JSON.stringify({ at: new Date(NOW - 95 * 60_000).toISOString() }));
    const beat = join(root, 'cos', 'inspection.json');
    writeFileSync(beat, '{"missing":0}');
    utimesSync(beat, new Date(NOW - 2 * 60_000), new Date(NOW - 2 * 60_000));
    expect(observeLedgerReceivers(root, NOW, 60, 1 << 20).COS).toEqual({ state: 'down', ledger: 'cos/intake.jsonl', ageMin: 95, prescription: false });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a repair lane conflict goes directly to recovery', () => {
  const rows = refusalRows([], [{ at: at(1), event: 'decision', action: 'refuse', cls: 'merge-conflict',
    pr: 42, head: 'a'.repeat(40), why: 'repair-lane' }], NOW - 3_600_000, NOW + 1);
  const audit = auditLanding({ ...base, rows });
  expect(audit.acts.find(a => a.act === 'repair-one')).toMatchObject({ owner: 'RUN-DOCTOR', pr: 42 });
});

test('repair-one queues into repair-wake.json idempotently; failed acts record 처방 못 함 and escalate after 3 consecutive failures', () => {
  expect(actResultOf(0)).toBe('done');
  expect(actResultOf(null)).toBe('처방 못 함');
  expect(actResultOf(1)).toBe('처방 못 함');

  const root = mkdtempSync(join(tmpdir(), 'landing-audit-wake-'));
  try {
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), [
      JSON.stringify({ at: at(10), event: 'decision', action: 'refuse', cls: 'ratchet-preflight', pr: 71, head: 'a'.repeat(40), why: 'ratchet=1' }),
      JSON.stringify({ at: at(5), event: 'decision', action: 'refuse', cls: 'stale-head', pr: 72, head: 'b'.repeat(40), why: 'stale' }),
    ].join('\n') + '\n');
    const calls: string[][] = [];
    const run = (argv: readonly string[]) => { calls.push([...argv]); return { rc: null, out: 'timeout' }; };
    const a1 = runAudit({ stateRoot: root, nowMs: NOW, run, branchOf: () => null });
    if ('reason' in a1) throw new Error(a1.reason);
    expect(calls.some(c => c[0] === 'land' && c[1] === 'repair')).toBe(false);
    expect(readRepairWake(root)?.prs ?? []).toEqual([]);
    expect(a1.acts.find(a => a.act === 'ratchet-owner-request')).toMatchObject({ pr: 71, owner: 'TC', result: '처방 못 함' });
    expect(calls.some(c => c.includes('TC') && c.some(s => s.includes('ratchet')))).toBe(true);
    expect(a1.acts.find(a => a.act === 'pregate-head')?.result).toBe('처방 못 함');

    const a2 = runAudit({ stateRoot: root, nowMs: NOW + 60_000, run, branchOf: () => null });
    const a3 = runAudit({ stateRoot: root, nowMs: NOW + 120_000, run, branchOf: () => null });
    if ('reason' in a2 || 'reason' in a3) throw new Error('unexpected reason');
    expect(readRepairWake(root)?.prs ?? []).toEqual([]);
    expect(consecutiveDoorFailures([a1, a2], a3.acts, 3).map(d => d.act)).toContain('pregate-head');
    expect(a3.notices?.some(n => n.why.includes('pregate-head') && n.why.includes('3번 연속'))).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('landRepairPlan ignores future landing, hold and repair records until observed', () => {
  const h = 'a'.repeat(40);
  const input = { churnClasses: ['merge-conflict'], ledger: [
    { at: at(10), pr: 81, head: h, event: 'refused', cls: 'merge-conflict' },
    { at: at(-1), pr: 81, head: h, event: 'landed' },
    { at: at(-1), pr: 81, head: h, event: 'decision', action: 'hold' },
  ], repairs: [{ at: at(-1), pr: 81, head: h }], excluded: new Map<string, string>(), wake: [] };
  expect(landRepairPlan(input, NOW).heads.map(x => x.pr)).toEqual([81]);
  expect(landRepairPlan(input, NOW + 60_000).heads).toEqual([]);
});

test('landRepairPlan reads decision/refuse and train rows in addition to refused', () => {
  const plan = landRepairPlan({
    churnClasses: ['merge-conflict'],
    ledger: [{ at: at(10), pr: 81, head: 'a'.repeat(40), event: 'decision', action: 'refuse', cls: 'merge-conflict' }],
    train: [{ at: at(5), pr: 82, head: 'b'.repeat(40), event: 'train.parked', why: 'needs-merge' } as never],
    repairs: [],
    excluded: new Map(),
    wake: [],
  }, NOW);
  expect(plan.classes.length).toBeGreaterThanOrEqual(2);
  expect(plan.heads.map(h => h.pr)).toEqual([81, 82]);
});

test('landRepairPlan tracks newer heads and train.landed from train rows and prunes stale wakes', () => {
  const h1 = '1'.repeat(40);
  const h2 = '2'.repeat(40);
  const h3 = '3'.repeat(40);
  const plan = landRepairPlan({
    churnClasses: ['merge-conflict'],
    ledger: [],
    train: [
      { at: at(20), pr: 91, head: h1, event: 'train.parked', why: 'needs-merge' },
      { at: at(10), pr: 91, head: h2, event: 'train.unpark' },
      { at: at(18), pr: 92, head: h3, event: 'train.parked', why: 'needs-merge' },
      { at: at(8), pr: 92, head: h3, event: 'train.landed' },
    ],
    repairs: [],
    excluded: new Map(),
    wake: [
      { pr: 91, head: h1, at: at(19) },
      { pr: 92, head: h3, at: at(17) },
    ],
  }, NOW);
  expect(plan.heads).toEqual([]);
  expect(plan.prune.sort()).toEqual([`91@${h1}`, `92@${h3}`].sort());
});

test('consecutiveDoorFailures escalates fail-fail-fail-success in one runAudit and resets streak for the next run', () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-audit-streak-'));
  try {
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), [
      JSON.stringify({ at: at(20), event: 'decision', action: 'refuse', cls: 'stale-head', pr: 101, head: 'a'.repeat(40), why: 'stale' }),
      JSON.stringify({ at: at(18), event: 'decision', action: 'refuse', cls: 'stale-head', pr: 102, head: 'b'.repeat(40), why: 'stale' }),
      JSON.stringify({ at: at(16), event: 'decision', action: 'refuse', cls: 'stale-head', pr: 103, head: 'c'.repeat(40), why: 'stale' }),
      JSON.stringify({ at: at(14), event: 'decision', action: 'refuse', cls: 'stale-head', pr: 104, head: 'd'.repeat(40), why: 'stale' }),
    ].join('\n') + '\n');
    const policy = { ...base.policy, acts_per_class_max: 4, door_fail_escalate_after: 3 };
    let call = 0;
    const run = () => {
      call++;
      return call <= 3 ? { rc: 1, out: `fail-${call}` } : { rc: 0, out: 'ok' };
    };
    const a1 = runAudit({ stateRoot: root, nowMs: NOW, run, policy, branchOf: () => 'OP/test' });
    if ('reason' in a1) throw new Error(a1.reason);
    expect(a1.acts.map(a => a.rc)).toEqual([1, 1, 1, 0]);
    expect(a1.notices?.some(n => n.why.includes('pregate-head') && n.why.includes('3번 연속'))).toBe(true);

    writeFileSync(join(root, 'land-graph', 'ledger.jsonl'),
      JSON.stringify({ at: at(5), event: 'decision', action: 'refuse', cls: 'stale-head', pr: 105, head: 'e'.repeat(40), why: 'stale' }) + '\n',
    );
    const a2 = runAudit({ stateRoot: root, nowMs: NOW + 60_000, run: () => ({ rc: 1, out: 'fail-after-reset' }), policy, branchOf: () => 'OP/test' });
    if ('reason' in a2) throw new Error(a2.reason);
    expect(a2.notices?.some(n => n.why.includes('pregate-head'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a stopped saturated door is not resolved merely because no one tried it for twelve hours', () => {
  const p = loadAuditPolicy().door_stop;
  const door = { act: 'author-notice', cause: 'receiver-saturated RUN-DOCTOR', times: 2, tried_at: new Date(NOW).toISOString(), all: false, prs: ['50854@19e1b9a97600'] };
  expect(settleActs([door], [], NOW + 12 * 3_600_000, p)).toEqual([door]);
});

test('a stopped saturated door scopes hold-back and recovery to that receiver across PRs', () => {
  const p = loadAuditPolicy().door_stop;
  const door = { act: 'author-notice', cause: 'receiver-saturated RUN-DOCTOR', times: 2, tried_at: new Date(NOW).toISOString(), all: false, prs: ['50854@19e1b9a97600'] };
  const otherPrSameOwner = { class: 'merge-conflict', act: 'author-notice', pr: 49187, head: 'de2f36368ddc', host: null, owner: 'RUN-DOCTOR', argv: ['msg', 'post'] };
  const otherOwner = { class: 'merge-conflict', act: 'author-notice', pr: 99999, head: 'aaaaaaaaaaaa', host: null, owner: 'GATE-DESK', argv: ['msg', 'post'] };
  const held = heldBack([door], [otherPrSameOwner, otherOwner], NOW + 60_000, p);
  expect(held.has(otherPrSameOwner)).toBe(true);
  expect(held.has(otherOwner)).toBe(false);
  expect(settleActs([door], [{ ...otherOwner, rc: 0, out: 'posted' }], NOW + 12 * 3_600_000, p)).toEqual([door]);
  expect(settleActs([door], [{ ...otherPrSameOwner, rc: 0, out: 'posted' }], NOW + 12 * 3_600_000, p)).toEqual([]);
  const doorAll = { ...door, all: true };
  expect(heldBack([doorAll], [otherOwner], NOW + 60_000, p).has(otherOwner)).toBe(false);
  expect(settleActs([doorAll], [{ ...otherOwner, rc: 0, out: 'posted' }], NOW + 12 * 3_600_000, p)).toEqual([doorAll]);
});
