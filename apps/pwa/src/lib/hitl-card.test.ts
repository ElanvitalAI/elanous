// DESKTOP-HITL-CARD — the page rules: badge count by tier, the OS notification plan, the deadline words, the default
// option and the desktop strip line. Expectations are literals (rule 11).
import { describe, expect, test } from 'bun:test';
import { deadlineLabel, decisionHref, defaultChoice, hitlBadgeCount, hitlPagePolicy, osNotificationPlan, workBadgeLine, type HitlDecision } from './hitl-card';

const quiet = { badge: false, os: false, push: false, telegram: false };
const badge = { badge: true, os: false, push: false, telegram: false };
const loud = { badge: true, os: true, push: true, telegram: true };
const d = (id: string, extra: Partial<HitlDecision> = {}): HitlDecision => ({
  id, title: `Decision ${id}`, situation: 's', options: [{ id: 'a', label: 'Go ahead' }, { id: 'b', label: 'Hold' }],
  recommendation: { option: 'b', why: 'safer' }, ...extra,
});

describe('hitl card rules', () => {
  test('the shipped page numbers parse', () => {
    expect(hitlPagePolicy()).toEqual({ pollVisibleMs: 10000, pollHiddenMs: 30000, pulseMs: 1600, approvalMaxAgeMs: 86400000 });
  });
  test('the badge counts badge tiers; a decision without surfaces (older daemon) counts', () => {
    expect(hitlBadgeCount([d('1', { surfaces: quiet }), d('2', { surfaces: badge }), d('3', { surfaces: loud }), d('4')])).toBe(3);
    expect(workBadgeLine(3)).toBe('elanous-work-badge 3');
  });
  test('OS notifications: only first-class ones, only while unfocused, and closed when the decision closes', () => {
    const plan = osNotificationPlan([d('1', { surfaces: badge }), d('2', { surfaces: loud }), d('3', { surfaces: loud })], new Set(['3', '9']), false);
    expect([plan.show.map((x) => x.id), plan.close]).toEqual([['2'], ['9']]);
    expect(osNotificationPlan([d('2', { surfaces: loud })], new Set(), true).show).toEqual([]);
  });
  test('deadline words and the default option', () => {
    const now = new Date('2026-12-03T21:00:00.000Z');
    expect(deadlineLabel('2026-12-03T21:24:00.000Z', now)).toBe('Due in 24 min');
    expect(deadlineLabel('2026-12-03T23:05:00.000Z', now)).toBe('Due in 2 h 5 min');
    expect(deadlineLabel('2026-12-03T20:57:00.000Z', now)).toBe('Overdue 3 min');
    expect(deadlineLabel(undefined, now)).toBeNull();
    expect(defaultChoice(d('1'))).toBe('b');
    expect(defaultChoice(d('1', { recommendation: { skipped: true, reason: 'none' } }))).toBe('a');
  });
  test('an Elan ask opens its organ board; another decision opens Home', () => {
    expect(decisionHref(d('D-1', { ask: { organ: 'kd-event-prep', node: 'booth-image' } }))).toBe('/work?organ=kd-event-prep&decision=D-1');
    expect(decisionHref(d('D-2'))).toBe('/home?decision=D-2');
  });
});
