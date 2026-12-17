// COS 문 — the pure verdict and the table (expectations are independent literals · rule 11).
import { expect, test } from 'bun:test';
import { cosDoorPolicyFrom, cosDoorVerdict, readCosDoorPolicy } from './cos-door.js';

const p = cosDoorPolicyFrom({ version: 1, seat: 'OP', steward: 'COS', steward_agent: 'steward-mail', stale_after_min: 15, pass_senders: ['STEWARD-MAIL', 'CLAUDE-OP'],
  urgent_reasons: ['crown', 'p0'], important_reasons: ['hand', 'decision', 'hq-reason'] })!;

test('the shipped table: OP → COS · steward-mail · 15 min · pass senders · urgent crown/p0 · important hand/decision/hq-reason', () => {
  const s = readCosDoorPolicy()!;
  expect([s.seat, s.steward, s.stewardAgent, s.staleAfterMs]).toEqual(['OP', 'COS', 'steward-mail', 900_000]);
  expect([...s.passSenders].sort()).toEqual(['CLAUDE-OP', 'COS', 'HUMAN-CEO', 'OP', 'STEWARD-MAIL']);
  expect([...s.urgentReasons].sort()).toEqual(['crown', 'p0']);
  expect([...s.importantReasons].sort()).toEqual(['decision', 'hand', 'hq-reason']);
});

test('a refused table opens the door (null)', () => {
  const base = { version: 1, seat: 'OP', steward: 'COS', steward_agent: 'steward-mail', stale_after_min: 15, urgent_reasons: ['crown'], important_reasons: ['hand'] };
  expect(cosDoorPolicyFrom({ ...base, version: 2 })).toBe(null);
  expect(cosDoorPolicyFrom({ ...base, steward: 'OP' })).toBe(null);
  expect(cosDoorPolicyFrom({ ...base, stale_after_min: 0 })).toBe(null);
  expect(cosDoorPolicyFrom({ ...base, urgent_reasons: [] })).toBe(null);
  expect(cosDoorPolicyFrom({ ...base, important_reasons: ['crown'], urgent_reasons: ['crown'] })).toBe(null);
});

test('verdicts: ① urgent stays with OP · ② important → COS · ③ routine → COS · stale/unknown steward → open · pass senders · other seats', () => {
  const post = (from: string, to = 'OP', refs: string[] = []) => ({ from, to, refs });
  const wake = (reason: string) => ({ verdict: 'wake-now' as const, reason });
  expect(cosDoorVerdict(p, post('HAND-01'), wake('crown'), 60_000)).toEqual({ action: 'pass', why: 'urgent (crown)' });
  expect(cosDoorVerdict(p, post('HAND-01'), wake('p0'), 60_000)).toEqual({ action: 'pass', why: 'urgent (p0)' });
  expect(cosDoorVerdict(p, post('HAND-01'), wake('hand'), 60_000)).toEqual({ action: 'steward', to: 'COS', tier: 'important' });
  expect(cosDoorVerdict(p, post('HAND-01'), wake('decision'), 60_000)).toEqual({ action: 'steward', to: 'COS', tier: 'important' });
  expect(cosDoorVerdict(p, post('HAND-01'), wake('something-new'), 60_000)).toEqual({ action: 'pass', why: 'urgent (something-new)' });
  expect(cosDoorVerdict(p, post('HAND-01'), { verdict: 'digest', reason: 'info' }, 60_000)).toEqual({ action: 'steward', to: 'COS', tier: 'routine' });
  expect(cosDoorVerdict(p, post('HAND-01'), { verdict: 'record-only', reason: 'ack' }, 60_000)).toEqual({ action: 'steward', to: 'COS', tier: 'routine' });
  expect(cosDoorVerdict(p, post('HAND-01'), wake('hand'), 16 * 60_000)).toEqual({ action: 'open', why: 'steward stale 16m' });
  expect(cosDoorVerdict(p, post('HAND-01'), { verdict: 'digest', reason: 'info' }, null)).toEqual({ action: 'open', why: 'steward never ticked' });
  expect(cosDoorVerdict(p, post('CLAUDE-OP'), { verdict: 'digest', reason: 'info' }, 60_000).action).toBe('pass');
  expect(cosDoorVerdict(p, post('OP'), { verdict: 'digest', reason: 'info' }, 60_000).action).toBe('pass');
  expect(cosDoorVerdict(p, post('HAND-01', 'TC'), { verdict: 'digest', reason: 'info' }, 60_000).action).toBe('pass');
  expect(cosDoorVerdict(p, post('HAND-01', 'OP', ['door-tier:routine']), { verdict: 'digest', reason: 'info' }, 60_000).action).toBe('pass');
  expect(cosDoorVerdict(p, post('HAND-01'), null, 60_000).action).toBe('pass');
});

test("UPWARD-MAIL (b): a sub-coordinator's card row passes the door (it waits for OP's 30-min card) · a decision row does not", () => {
  const wake = { verdict: 'wake-now' as const, reason: 'decision' };
  expect(cosDoorVerdict(p, { from: 'TC', to: 'OP', refs: ['upward:fold'] }, wake, 60_000)).toEqual({ action: 'pass', why: "the HQ's 30-min card" });
  expect(cosDoorVerdict(p, { from: 'TC', to: 'OP', refs: ['upward:fold'] }, { verdict: 'digest', reason: 'info' }, 60_000)).toEqual({ action: 'pass', why: "the HQ's 30-min card" });
  expect(cosDoorVerdict(p, { from: 'TC', to: 'OP', refs: ['upward:decision'] }, wake, 60_000)).toEqual({ action: 'steward', to: 'COS', tier: 'important' });
});

test('AUD-SUP-REPRESENTATIVE: the shipped agenda lane — AUD (⊕ its old address) → OP agenda · its slot card keeps the tiers · ① stays urgent', () => {
  const s = readCosDoorPolicy()!;
  expect([[...s.agenda.senders].sort(), s.agenda.keepRefPrefixes]).toEqual([['AUD', 'SUPERVISOR-AUDITOR'], ['sup-report']]);
  const wake = (reason: string) => ({ verdict: 'wake-now' as const, reason });
  expect(cosDoorVerdict(s, { from: 'AUD', to: 'OP', refs: ['incident:readback:wake:OP:msg:228297:2026-11-29T23:06:00Z:0'] }, wake('decision'), 60_000)).toEqual({ action: 'agenda', why: 'agenda (AUD · decision)' });
  expect(cosDoorVerdict(s, { from: 'SUPERVISOR-AUDITOR', to: 'OP', refs: [] }, { verdict: 'digest', reason: 'routine-request' }, 60_000)).toEqual({ action: 'agenda', why: 'agenda (SUPERVISOR-AUDITOR · routine-request)' });
  expect(cosDoorVerdict(s, { from: 'AUD', to: 'OP', refs: ['sup-report:20261130-13'] }, wake('decision'), 60_000)).toEqual({ action: 'steward', to: 'COS', tier: 'important' });
  // ① urgent never folds into the agenda: seat_reader organ (OP-SENDERS-REROUTE) → the OP organ's captain intake at once
  expect(cosDoorVerdict(s, { from: 'AUD', to: 'OP', refs: [] }, wake('p0'), 60_000)).toEqual({ action: 'steward', to: 'COS', tier: 'urgent' });
  // the agenda lane needs no fresh steward (it never goes to COS)
  expect(cosDoorVerdict(s, { from: 'AUD', to: 'OP', refs: [] }, wake('decision'), null)).toEqual({ action: 'agenda', why: 'agenda (AUD · decision)' });
  expect(cosDoorVerdict(s, { from: 'AUD', to: 'TC', refs: [] }, wake('decision'), 60_000)).toEqual({ action: 'pass', why: 'not the door seat' });
  // a table without the key has no agenda lane
  expect(p.agenda.senders.size).toBe(0);
});
