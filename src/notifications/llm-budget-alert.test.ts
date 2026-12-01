import { describe, expect, test } from 'bun:test';
import {
  buildLlmBudgetAlert,
  llmBudgetAlertToNotification,
  llmBudgetSnapshotToNotification,
  loadLlmBudgetAlertPolicy,
  type LlmBudgetSnapshot,
} from './adapters.js';
import { NotificationStore } from './store.js';

const BASE_TS = Date.UTC(2026, 8, 30, 13, 30, 0); // 2026-09-30 22:30 Asia/Seoul
const DAY_MS = 86_400_000;
const isoAtOffsetDays = (days: number, hh: number, mm: number): string =>
  new Date(Date.UTC(2026, 8, 30 + days, hh, mm, 0)).toISOString();

function snap(over: Partial<LlmBudgetSnapshot> = {}): LlmBudgetSnapshot {
  const ninetyTwoDaysLater = new Date(BASE_TS + 92 * DAY_MS).toISOString();
  return {
    at: new Date(BASE_TS).toISOString(),
    credits: {
      total: 199_287,
      usedToday: 0,
      paceTarget: 2_200,
      expiresAt: ninetyTwoDaysLater,
      useFirst: true,
    },
    accounts: [
      { name: 'acct-alpha', subscriptionRemainingPct: 10, credits: 0, resetInHours: 20 },
      { name: 'acct-beta', subscriptionRemainingPct: 0, credits: 65_833, resetInHours: 76 },
      { name: 'acct-gamma', subscriptionRemainingPct: 8, credits: 0, resetInHours: 30 },
    ],
    selected: { account: 'acct-alpha', reason: 'subscription' },
    ...over,
  };
}

const INTERNAL = /자는|판정|acct-alpha|acct-beta|acct-gamma|한도 참/;

describe('notifications LLM budget alert adapter (NOTIFY-INTO-NOTIFICATIONS)', () => {
  test('loads thresholds from graphs/policies/llm-budget-alert.yaml', () => {
    const policy = loadLlmBudgetAlertPolicy();
    expect(policy.expiryWarnDays).toBe(7);
    expect(policy.paceCheckHour).toBe(18);
    expect(policy.paceBehindRatio).toBe(0.5);
    expect(policy.publicFallbackProviders.has('grok')).toBe(true);
  });

  test('credits-first policy with subscription picked -> one decision, pace line, zero internal words, adapts into NotificationStore', () => {
    const store = new NotificationStore({ now: () => BASE_TS });
    const { alert, notification } = llmBudgetSnapshotToNotification('budget-session', snap());
    expect(alert.send).toBe(true);
    expect(alert.key).toBe('pace-behind:2026-09-30');
    const lines = alert.text.split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('구독 계정이 먼저');
    expect(lines[1]).toContain('오늘 0 / 목표 2,200 · 남은 크레딧 199,287');
    expect(lines[2]!.startsWith('할 일:')).toBe(true);
    expect(alert.text).not.toMatch(INTERNAL);
    expect(alert.text.includes('크레딧으로 진행 중')).toBe(false);

    expect(notification).not.toBeNull();
    const pushed = store.push(notification!);
    expect(pushed.kind).toBe('status');
    expect(pushed.title).toBe(lines[0]);
    expect(pushed.meta?.source).toBe('llm-budget-alert');
    expect(pushed.meta?.alertKey).toBe(alert.key);
    expect(store.unreadCount('budget-session')).toBe(1);
  });

  test('same state again is silent and returns null notification; a new day speaks once more', () => {
    const first = buildLlmBudgetAlert(snap());
    const repeat = buildLlmBudgetAlert(snap(), first.key);
    expect(repeat).toEqual({ send: false, key: first.key, text: '' });
    expect(llmBudgetAlertToNotification('budget-session', repeat)).toBeNull();

    const nextDay = buildLlmBudgetAlert(snap({ at: isoAtOffsetDays(1, 10, 0) }), first.key);
    expect(nextDay.key).toBe('pace-behind:2026-10-01');
    expect(nextDay.send).toBe(true);
  });

  test('morning zero is normal — no pace alert before policy pace_check_hour', () => {
    const morning = buildLlmBudgetAlert(snap({ at: isoAtOffsetDays(1, 0, 30) })); // 09:30 Asia/Seoul
    expect(morning.send).toBe(false);
    expect(morning.key).toBe('ok');
  });

  test('on pace is silent', () => {
    const onPace = buildLlmBudgetAlert(
      snap({
        credits: {
          total: 190_000,
          usedToday: 2_300,
          paceTarget: 2_200,
          expiresAt: isoAtOffsetDays(92, 0, 0),
          useFirst: true,
        },
        selected: { reason: 'credits', account: 'acct-beta' },
      }),
    );
    expect(onPace.send).toBe(false);
  });

  test('fallback to public provider maps to escalation notification and hides internal names', () => {
    const { alert, notification } = llmBudgetSnapshotToNotification(
      'budget-session',
      snap({ selected: { reason: 'fallback' }, fallback: { provider: 'grok', remainingPct: 37 } }),
    );
    expect(alert.key).toBe('fallback:grok');
    expect(alert.text).toContain('grok 로 일하고 있습니다(남은 37%)');
    expect(alert.text).toContain('20시간 뒤 돌아옵니다');
    expect(alert.text).toContain('할 일: 없음');
    expect(alert.text).not.toMatch(INTERNAL);
    expect(notification?.kind).toBe('escalation');
  });

  test('nothing usable maps to error notification and asks for action', () => {
    const { alert, notification } = llmBudgetSnapshotToNotification(
      'budget-session',
      snap({ selected: { reason: 'none' } }),
    );
    expect(alert.key).toBe('blocked');
    expect(alert.text.split('\n')[0]).toContain('작업이 멈췄습니다');
    expect(alert.text).toContain('구독 계정 3개');
    expect(notification?.kind).toBe('error');
  });

  test('imminent expiry outranks pace alert and elapsed expiry stays silent', () => {
    const expiresAt = isoAtOffsetDays(10, 0, 0);
    const soon = buildLlmBudgetAlert(
      snap({
        at: isoAtOffsetDays(6, 13, 0),
        credits: { total: 199_287, usedToday: 0, paceTarget: 2_200, expiresAt, useFirst: true },
      }),
    );
    expect(soon.key).toBe('expiry:4');
    expect(soon.text.split('\n')[0]).toBe('💳 크레딧 199,287 이 4일 뒤 사라집니다.');
    expect(soon.text.split('\n')).toHaveLength(3);
    expect(llmBudgetAlertToNotification('budget-session', soon)?.kind).toBe('escalation');

    const today = buildLlmBudgetAlert(
      snap({
        at: isoAtOffsetDays(10, 0, 0),
        credits: { total: 199_287, usedToday: 0, paceTarget: 2_200, expiresAt, useFirst: true },
      }),
    );
    expect(today.key).toBe('expiry:0');
    expect(today.text).toContain('오늘 사라집니다');

    const past = buildLlmBudgetAlert(
      snap({
        at: isoAtOffsetDays(11, 13, 30),
        credits: { total: 199_287, usedToday: 0, paceTarget: 2_200, expiresAt, useFirst: true },
      }),
    );
    expect(past).toEqual({ send: false, key: 'ok', text: '' });
  });

  test('unknown internal fallback names are redacted to fallback:unknown and stay deduped', () => {
    for (const internalName of ['acct-alpha', 'ACCT-BETA', 'private-account-not-in-list']) {
      const state = snap({ selected: { reason: 'fallback', account: 'acct-alpha' }, fallback: { provider: internalName } });
      const a = buildLlmBudgetAlert(state);
      expect(a.send).toBe(true);
      expect(a.key).toBe('fallback:unknown');
      expect(a.text).toContain('대체 모델로 일하고 있습니다');
      expect(a.text).not.toContain(internalName);
      expect(a.key).not.toContain(internalName);
      expect(a.text).not.toMatch(INTERNAL);
      expect(buildLlmBudgetAlert(state, a.key)).toEqual({ send: false, key: a.key, text: '' });
    }
  });
});
