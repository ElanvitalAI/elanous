// NT1 — LLM budget alert surface adapter (merged from src/notify into src/notifications · NOTIFY-INTO-NOTIFICATIONS).
// Policy thresholds live in `graphs/policies/llm-budget-alert.yaml` (zero hardcoded thresholds here).
//
// Rules:
//   1. One alert = one decision + one action — first line states what changed, last line states what to do.
//   2. Silence when unchanged — same state `key` as `prevKey` yields `send: false`.
//   3. No contradictions — never mix exhausted-limit and credits-active wording; pick exactly one top state.
//   4. Zero internal jargon or private account names in alert text (count accounts as `계정 N개`).
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { NotificationKind, NotificationPushInput } from './store.js';

export interface LlmBudgetAccount {
  name: string;
  /** Subscription remaining percentage (0..100), if known. */
  subscriptionRemainingPct?: number;
  /** Credit balance for this account, if known. */
  credits?: number;
  resetInHours?: number;
}

export interface LlmBudgetSnapshot {
  /** ISO timestamp (date and hour sliced in Asia/Seoul). */
  at: string;
  credits: {
    total: number;
    usedToday: number;
    /** Daily target burn (policy `credits.pace`). */
    paceTarget: number;
    /** ISO date when credits expire. */
    expiresAt?: string;
    /** Whether policy prefers spending credits first. */
    useFirst?: boolean;
  };
  accounts: LlmBudgetAccount[];
  selected: { account?: string; reason: 'subscription' | 'credits' | 'fallback' | 'none' };
  fallback?: { provider: string; remainingPct?: number };
}

export interface LlmBudgetAlert {
  send: boolean;
  /** Deduplication state key — pass as `prevKey` on the next poll. */
  key: string;
  text: string;
}

export interface LlmBudgetAlertPolicy {
  readonly expiryWarnDays: number;
  readonly paceCheckHour: number;
  readonly paceBehindRatio: number;
  readonly publicFallbackProviders: ReadonlySet<string>;
}

const REPO_ROOT = resolve(import.meta.dir, '../..');
const DEFAULT_POLICY_PATH = join(REPO_ROOT, 'graphs', 'policies', 'llm-budget-alert.yaml');

let cachedPolicy: LlmBudgetAlertPolicy | null = null;

export function loadLlmBudgetAlertPolicy(policyPath = DEFAULT_POLICY_PATH): LlmBudgetAlertPolicy {
  if (policyPath === DEFAULT_POLICY_PATH && cachedPolicy) return cachedPolicy;
  const raw = parse(readFileSync(policyPath, 'utf8')) as {
    expiry_warn_days?: unknown;
    pace_check_hour?: unknown;
    pace_behind_ratio?: unknown;
    public_fallback_providers?: unknown;
  } | null;
  if (!raw || typeof raw !== 'object') {
    throw new Error(`llm-budget-alert policy unreadable: ${policyPath}`);
  }
  const expiryWarnDays = Number(raw.expiry_warn_days);
  const paceCheckHour = Number(raw.pace_check_hour);
  const paceBehindRatio = Number(raw.pace_behind_ratio);
  const providers = Array.isArray(raw.public_fallback_providers)
    ? raw.public_fallback_providers.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim())
    : [];
  if (!Number.isFinite(expiryWarnDays) || !Number.isFinite(paceCheckHour) || !Number.isFinite(paceBehindRatio)) {
    throw new Error(`llm-budget-alert policy missing numeric fields: ${policyPath}`);
  }
  const policy: LlmBudgetAlertPolicy = {
    expiryWarnDays,
    paceCheckHour,
    paceBehindRatio,
    publicFallbackProviders: new Set(providers),
  };
  if (policyPath === DEFAULT_POLICY_PATH) cachedPolicy = policy;
  return policy;
}

const formatCount = (v: number): string => Math.round(v).toLocaleString('ko-KR');

function seoulParts(iso: string): { date: string; hour: number } {
  const d = new Date(iso);
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}

const MS_PER_DAY = 86_400_000; // not-policy: calendar day conversion

function daysBetween(fromIso: string, toIso: string): number {
  const a = Date.parse(seoulParts(fromIso).date);
  const b = Date.parse(seoulParts(toIso).date);
  return Math.round((b - a) / MS_PER_DAY);
}

function mmdd(iso: string): string {
  const { date } = seoulParts(iso);
  return `${date.slice(5, 7)}-${date.slice(8, 10)}`;
}

function creditsLine(s: LlmBudgetSnapshot): string {
  const parts = [
    `오늘 ${formatCount(s.credits.usedToday)} / 목표 ${formatCount(s.credits.paceTarget)}`,
    `남은 크레딧 ${formatCount(s.credits.total)}`,
  ];
  if (s.credits.expiresAt) parts.push(`${mmdd(s.credits.expiresAt)} 만료`);
  return parts.join(' · ');
}

/** Pick at most one highest-priority budget state; stay silent when ok or unchanged from `prevKey`. */
export function buildLlmBudgetAlert(
  now: LlmBudgetSnapshot,
  prevKey?: string,
  policy: LlmBudgetAlertPolicy = loadLlmBudgetAlertPolicy(),
): LlmBudgetAlert {
  const { date, hour } = seoulParts(now.at);
  const accounts = now.accounts.length;
  let key = 'ok';
  let lines: string[] = [];

  const expiryDays = now.credits.expiresAt ? daysBetween(now.at, now.credits.expiresAt) : undefined;

  if (now.selected.reason === 'none') {
    key = 'blocked';
    lines = [
      '⛔ LLM 을 쓸 곳이 없어 작업이 멈췄습니다.',
      `구독 계정 ${accounts}개 한도 · 크레딧·대체 모델도 못 씁니다.`,
      '할 일: 크레딧 사용을 허락하거나 대체 모델 키를 확인해 주세요.',
    ];
  } else if (now.selected.reason === 'fallback') {
    const soonest = now.accounts
      .map((a) => a.resetInHours)
      .filter((h): h is number => typeof h === 'number' && Number.isFinite(h) && h > 0)
      .sort((a, b) => a - b)[0];
    const candidate = now.fallback?.provider?.trim();
    const provider = candidate && policy.publicFallbackProviders.has(candidate) ? candidate : undefined;
    key = `fallback:${provider || 'unknown'}`;
    lines = [
      `⚠️ codex 를 못 써서 ${provider ? `${provider} 로` : '대체 모델로'} 일하고 있습니다${typeof now.fallback?.remainingPct === 'number' ? `(남은 ${Math.round(now.fallback.remainingPct)}%)` : ''}.`,
      soonest !== undefined ? `codex 는 ${Math.ceil(soonest)}시간 뒤 돌아옵니다.` : 'codex 가 언제 돌아오는지 아직 모릅니다.',
      '할 일: 없음 — 참고만 하세요.',
    ];
  } else if (
    expiryDays !== undefined
    && expiryDays >= 0
    && expiryDays <= policy.expiryWarnDays
    && now.credits.total > 0
  ) {
    key = `expiry:${expiryDays}`;
    lines = [
      `💳 크레딧 ${formatCount(now.credits.total)} 이 ${expiryDays === 0 ? '오늘' : `${expiryDays}일 뒤`} 사라집니다.`,
      creditsLine(now),
      '할 일: 만료 전에 크레딧 사용을 확인해 주세요.',
    ];
  } else if (
    now.credits.useFirst
    && now.credits.total > 0
    && (expiryDays === undefined || expiryDays >= 0)
    && hour >= policy.paceCheckHour
    && now.credits.usedToday < now.credits.paceTarget * policy.paceBehindRatio
  ) {
    key = `pace-behind:${date}`;
    lines = [
      now.selected.reason === 'credits'
        ? '💳 크레딧을 먼저 쓰는 중인데 오늘 쓴 양이 목표의 절반이 안 됩니다.'
        : '💳 크레딧을 먼저 쓰라는 방침인데 오늘은 구독 계정이 먼저 쓰였습니다.',
      creditsLine(now),
      now.selected.reason === 'credits'
        ? '할 일: 없음 — 맡긴 일이 적었던 날입니다.'
        : '할 일: 없음 — 기술 담당이 순서를 고치는 중입니다.',
    ];
  }

  const send = key !== 'ok' && key !== prevKey;
  return { send, key, text: send ? lines.join('\n') : '' };
}

function alertKindForKey(key: string): NotificationKind {
  if (key === 'blocked') return 'error';
  if (key.startsWith('fallback:') || key.startsWith('expiry:')) return 'escalation';
  return 'status';
}

/** Adapt an `LlmBudgetAlert` into a `NotificationPushInput` for `NotificationStore.push(...)`. */
export function llmBudgetAlertToNotification(
  sessionId: string,
  alert: LlmBudgetAlert,
): NotificationPushInput | null {
  if (!alert.send || alert.text.length === 0) return null;
  const parts = alert.text.split('\n');
  const title = parts[0] ?? alert.key;
  const body = parts.slice(1).join('\n');
  const actionLine = parts[parts.length - 1];
  return {
    sessionId,
    kind: alertKindForKey(alert.key),
    title,
    ...(body.length > 0 ? { body } : {}),
    meta: {
      source: 'llm-budget-alert',
      alertKey: alert.key,
      ...(actionLine ? { action: actionLine } : {}),
    },
  };
}

/** Evaluate a budget snapshot and immediately produce both the alert and its NotificationStore payload. */
export function llmBudgetSnapshotToNotification(
  sessionId: string,
  now: LlmBudgetSnapshot,
  prevKey?: string,
  policy: LlmBudgetAlertPolicy = loadLlmBudgetAlertPolicy(),
): { alert: LlmBudgetAlert; notification: NotificationPushInput | null } {
  const alert = buildLlmBudgetAlert(now, prevKey, policy);
  return { alert, notification: llmBudgetAlertToNotification(sessionId, alert) };
}
