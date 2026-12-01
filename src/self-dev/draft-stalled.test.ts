// PIN-LIVENESS-ONE — the ONE stalled-draft predicate judged by kit/pin-liveness (draftPrSpec · deadlineRule inclusive).
// Literal boundaries (rule 11): stalled at exactly 24 h and after · 1 ms before = not · non-finite / negative = not.
import { describe, expect, test } from 'bun:test';
import { decideDraft, draftStalled, type DraftTriageInput } from './draft-triage-rules.js';

const MS_H = 1 / 3_600_000; // one millisecond in hours
const base: DraftTriageInput = { draft: { number: 1, title: 'same goal', branch: 'self-impl/x-goalid-a1b2c3-run' }, runStatus: 'completed', mergedTwins: [], ageHours: 30, liveBranches: new Set() };

describe('draftStalled boundary (kit/pin-liveness)', () => {
  test('exactly 24 h = stalled · 1 ms before = not · 1 ms after = stalled', () => {
    expect(draftStalled(24)).toBe(true);
    expect(draftStalled(24 - MS_H)).toBe(false);
    expect(draftStalled(24 + MS_H)).toBe(true);
  });
  test('the double just below 24 is not stalled (with monotone scaling this pins `≥ 1440 min` ⇔ `h ≥ 24`)', () => {
    expect(24 - 2 ** -48 < 24).toBe(true); // 출처: #41199 — the largest IEEE-754 double below STALLED_DRAFT_HOURS 24
    expect(draftStalled(24 - 2 ** -48)).toBe(false);
  });
  test('no evidence (NaN) · ±Infinity · negative · 0 = not stalled · a huge finite idle = stalled', () => {
    for (const h of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, 0]) expect(draftStalled(h)).toBe(false);
    expect(draftStalled(1e305)).toBe(true);
  });
  test('decideDraft at the boundary (stale-unobserved · stale-ended-run · final run)', () => {
    expect(decideDraft({ ...base, runStatus: undefined, ageHours: 24 })).toEqual({ action: 'close', reason: 'stale-unobserved' });
    expect(decideDraft({ ...base, runStatus: undefined, ageHours: 24 - MS_H })).toEqual({ action: 'keep', reason: 'unobserved' });
    expect(decideDraft({ ...base, runStatus: undefined, ageHours: Number.NaN })).toEqual({ action: 'keep', reason: 'unobserved' });
    expect(decideDraft({ ...base, ageHours: 24 })).toEqual({ action: 'close', reason: 'stale-ended-run' });
    expect(decideDraft({ ...base, ageHours: 24 - MS_H })).toEqual({ action: 'keep', reason: 'recent' });
    expect(decideDraft({ ...base, runStatus: 'self-implement.result final', ageHours: 24 }).action).toBe('close');
    expect(decideDraft({ ...base, runStatus: 'self-implement.result final', ageHours: 24 - MS_H }).action).toBe('keep');
  });
});
