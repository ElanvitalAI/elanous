// IDLE-WITH-WORK-CLAIM-FOR — the pure rules of the idle-wake escalation (literal expectations · OPS-RULES 11).
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { idleEscalation, nextWakeFromDir, parkRow, readIdleEscalatePolicy, seatDeferrals, unansweredAsk } from './idle-wake-escalate.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
// 출처: #40903 — the shipped escalate block of graphs/triggers/idle-with-work-wake.yaml, read back literally
const yamlBlock = { claim_after_defers: 2, far_wake_min: 120, steward_answer_min: 15, stewards: ['hand-steward', 'STEWARD-MAIL'], claim_by: 'HAND-STEWARD', park_on: 'OP', max_parked: 2, ask_window_min: 240 };
const now = Date.parse('2026-11-30T00:00:00Z');

test('policy: the YAML block, upper-cased · a missing number or list = off', () => {
  // 출처: #40903 — the same shipped escalate block, camel-cased by readIdleEscalatePolicy
  expect(readIdleEscalatePolicy(yamlBlock)).toEqual({ claimAfterDefers: 2, farWakeMin: 120, stewardAnswerMin: 15, stewards: ['HAND-STEWARD', 'STEWARD-MAIL'], claimBy: 'HAND-STEWARD', parkOn: 'OP', maxParked: 2, askWindowMin: 240 });
  expect(readIdleEscalatePolicy({ ...yamlBlock, max_parked: undefined })).toBeNull();
  expect(readIdleEscalatePolicy(undefined)).toBeNull();
  expect(readIdleEscalatePolicy({ ...yamlBlock, far_wake_min: 0 })).toBeNull();
  expect(readIdleEscalatePolicy({ ...yamlBlock, stewards: 'HAND-STEWARD' })).toBeNull();
});

test('deferrals: posted wakes in a row while a target · a line without the seat or a claim stops the count', () => {
  const lines = [
    { targets: ['HAND-1'], posted: ['HAND-1'] },
    { targets: [], posted: [] },                               // it left (busy) → the count starts after this
    { targets: ['HAND-1', 'HAND-2'], posted: ['HAND-1', 'HAND-2'] },
    { targets: ['HAND-1', 'HAND-2'], posted: ['HAND-2'] },     // HAND-1 skipped (window) — no deferral, no stop
    { targets: ['HAND-1', 'HAND-2'], posted: ['HAND-1'], claimed: ['HAND-2'] },
  ];
  expect(seatDeferrals(lines, 'hand-1')).toBe(2);
  expect(seatDeferrals(lines, 'HAND-2')).toBe(0);
  expect(seatDeferrals([], 'HAND-1')).toBe(0);
});

test('escalation: missing party → return · silent steward / far wake → park (≤ max_parked) · no WIP → claim · live party → plain', () => {
  const p = readIdleEscalatePolicy(yamlBlock)!;
  const base = { held: ['CELL-1'], parked: 0, defers: 0, missing: null, nextWakeMs: null, stewardSilent: null, ask: null, nowMs: now };
  expect(idleEscalation({ ...base, missing: { party: 'rel', why: 'nobody answers REL' } }, p))
    .toEqual({ cause: 'missing-party', action: 'return', cells: ['CELL-1'], on: 'REL', why: 'waits on REL — nobody answers REL' });
  expect(idleEscalation({ ...base, held: [], missing: { party: 'REL', why: 'x' } }, p)).toEqual({ cause: 'missing-party', action: 'claim', cells: [], on: 'REL', why: 'waits on REL — x' });
  expect(idleEscalation({ ...base, nextWakeMs: now + 170 * 60_000, ask: { id: 21, to: 'TC', ageMin: 30 } }, p))
    .toEqual({ cause: 'far-wake', action: 'park', cells: ['CELL-1'], on: 'TC', mailId: 21, why: 'next wake 02:50Z is 170 min away (≥ 120) · waiting on TC #21' });
  expect(idleEscalation({ ...base, nextWakeMs: now + 170 * 60_000 }, p))
    .toEqual({ cause: 'far-wake', action: 'park', cells: ['CELL-1'], on: 'OP', why: 'next wake 02:50Z is 170 min away (≥ 120)' });
  expect(idleEscalation({ ...base, nextWakeMs: now + 119 * 60_000 }, p)).toBeNull();
  expect(idleEscalation({ ...base, stewardSilent: { id: 7, to: 'HAND-STEWARD', ageMin: 16 } }, p))
    .toEqual({ cause: 'steward-silent', action: 'park', cells: ['CELL-1'], on: 'HAND-STEWARD', mailId: 7, why: 'mail #7 to HAND-STEWARD unanswered 16 min (≥ 15)' });
  expect(idleEscalation({ ...base, parked: 2, stewardSilent: { id: 7, to: 'HAND-STEWARD', ageMin: 16 } }, p)).toEqual({ refused: 'steward-silent: parked 2 + 1 > max_parked 2' });
  expect(idleEscalation({ ...base, defers: 5 }, p)).toBeNull();     // WIP on a live party: defers alone never park it
  expect(idleEscalation({ ...base, held: [], defers: 2 }, p)).toEqual({ cause: 'defers', action: 'claim', cells: [], on: '', why: '2 wakes in a row without a claim (≥ 2)' });
  expect(idleEscalation({ ...base, held: [], defers: 1 }, p)).toBeNull();
});

test('unanswered ask: to the stewards (≥ 15 · < 60 min) or to anyone · a reply_to from that recipient answers it', () => {
  const iso = (min: number) => new Date(now - min * 60_000).toISOString();
  const rows = [
    { id: 1, sender: 'HAND-1', recipient: 'HAND-STEWARD', kind: 'coord', createdAt: iso(20), replyTo: null },
    { id: 2, sender: 'HAND-2', recipient: 'HAND-STEWARD', kind: 'coord', createdAt: iso(20), replyTo: null },
    { id: 3, sender: 'HAND-STEWARD', recipient: 'HAND-2', kind: 'reply', createdAt: iso(10), replyTo: 2 },
    { id: 4, sender: 'HAND-3', recipient: 'HAND-STEWARD', kind: 'coord', createdAt: iso(10), replyTo: null },   // too young
    { id: 5, sender: 'HAND-4', recipient: 'HAND-STEWARD', kind: 'info', createdAt: iso(20), replyTo: null },    // not a question
    { id: 6, sender: 'HAND-5', recipient: 'HAND-STEWARD', kind: 'request', createdAt: iso(90), replyTo: null }, // too old
    { id: 7, sender: 'HAND-5', recipient: 'TC', kind: 'request', createdAt: iso(90), replyTo: null },
  ];
  const st = ['HAND-STEWARD'];
  expect(unansweredAsk(rows, 'HAND-1', st, 15, 60, now)).toEqual({ id: 1, to: 'HAND-STEWARD', ageMin: 20 });
  expect([2, 3, 4, 5].map(n => unansweredAsk(rows, `HAND-${n}`, st, 15, 60, now))).toEqual([null, null, null, null]);
  expect(unansweredAsk(rows, 'HAND-5', null, 0, 240, now)).toEqual({ id: 7, to: 'TC', ageMin: 90 });
});

test('park row: a block row the hand keeps (park true · its ask as the reply anchor)', () => {
  expect(parkRow({ version: '0.3.40', cell: 'CELL-1', seat: 'hand-1', on: 'tc', mailId: 21, reason: 'far wake', atMs: now }))
    .toEqual({ op: 'block', at: '2026-11-30T00:00:00.000Z', version: '0.3.40', cell: 'CELL-1', by: 'HAND-1', on: 'TC', reason: 'far wake', park: true, mailId: 21 });
});

test('next wake: the earliest future dueAt of the newest wakeup file · none = null', () => {
  const d = mkdtempSync(join(tmpdir(), 'idle-esc-wake-')); dirs.push(d);
  const w = join(d, 'HAND-1', 'wakeups'); mkdirSync(w, { recursive: true });
  expect(nextWakeFromDir(w, now)).toBeNull();
  writeFileSync(join(w, 'old.json'), JSON.stringify([{ dueAt: now + 5 * 60_000 }]));
  utimesSync(join(w, 'old.json'), new Date(now - 3_600_000), new Date(now - 3_600_000));
  writeFileSync(join(w, 'new.json'), JSON.stringify([{ dueAt: now - 60_000 }, { dueAt: now + 170 * 60_000 }, { dueAt: now + 200 * 60_000 }]));
  utimesSync(join(w, 'new.json'), new Date(now - 60_000), new Date(now - 60_000)); // the newer file (explicit · never the wall clock)
  expect(nextWakeFromDir(w, now)).toBe(now + 170 * 60_000);
  expect(nextWakeFromDir(join(d, 'NOPE', 'wakeups'), now)).toBeNull();
});
