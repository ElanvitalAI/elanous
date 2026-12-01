// SIM-WORLD supervisors · NOTIFY-INTO-NOTIFICATIONS (0.4.7 P2 · TC)
// Proves:
// 1. `src/notify` contains 0 files (absorbed into `src/notifications/`).
// 2. Policy thresholds load from `graphs/policies/llm-budget-alert.yaml`.
// 3. Budget alert evaluation + NotificationStore adapter handles pace-behind, dedup silence,
//    fallback redaction, imminent expiry, and blocked state deterministically across 5 seeds.
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  buildLlmBudgetAlert,
  llmBudgetSnapshotToNotification,
  loadLlmBudgetAlertPolicy,
  type LlmBudgetSnapshot,
} from '../../../notifications/adapters.js';
import { NotificationStore } from '../../../notifications/store.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const BASE_TS = Date.UTC(2026, 8, 30, 13, 30, 0); // 2026-09-30 22:30 Asia/Seoul
const DAY_MS = 86_400_000; // not-policy: calendar day conversion

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

function makeSnapshot(seed: number, over: Partial<LlmBudgetSnapshot> = {}): LlmBudgetSnapshot {
  const nowMs = BASE_TS + seed * DAY_MS;
  return {
    at: new Date(nowMs).toISOString(),
    credits: {
      total: 150_000 + seed * 1_000,
      usedToday: 0,
      paceTarget: 2_000,
      expiresAt: new Date(nowMs + 45 * DAY_MS).toISOString(),
      useFirst: true,
    },
    accounts: [
      { name: `acct-a-${seed}`, subscriptionRemainingPct: 12, credits: 0, resetInHours: 14 + seed },
      { name: `acct-b-${seed}`, subscriptionRemainingPct: 0, credits: 50_000, resetInHours: 48 },
    ],
    selected: { account: `acct-a-${seed}`, reason: 'subscription' },
    ...over,
  };
}

async function sceneNotifyIntoNotifications(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;

  // 1. Done-when: src/notify has 0 files
  const legacyDir = join(REPO, 'src', 'notify');
  if (existsSync(legacyDir)) {
    const entries = readdirSync(legacyDir);
    if (entries.length > 0) {
      return fail('legacy-src-notify-still-present', { entries });
    }
  }

  // 2. Policy loads from graphs/policies/llm-budget-alert.yaml
  const policy = loadLlmBudgetAlertPolicy();
  if (!policy.publicFallbackProviders.has('grok') || !Number.isFinite(policy.expiryWarnDays)) {
    return fail('policy-load-invalid', {
      expiryWarnDays: policy.expiryWarnDays,
      paceCheckHour: policy.paceCheckHour,
    });
  }

  // 3. Full adapter + NotificationStore pipeline across states
  const store = new NotificationStore({ now: () => BASE_TS + seed * DAY_MS });
  const sid = `budget-sim-s${seed}`;

  // 3a. Pace-behind emits once -> NotificationStore kind='status', repeat is silent
  const pace1 = llmBudgetSnapshotToNotification(sid, makeSnapshot(seed), undefined, policy);
  if (!pace1.alert.send || !pace1.notification || pace1.notification.kind !== 'status') {
    return fail('pace-behind-adapter-failed', pace1);
  }
  store.push(pace1.notification);
  const paceDup = llmBudgetSnapshotToNotification(sid, makeSnapshot(seed), pace1.alert.key, policy);
  if (paceDup.alert.send || paceDup.notification !== null) {
    return fail('pace-behind-dedup-failed', paceDup);
  }

  // 3b. Fallback redacts private provider names -> kind='escalation'
  const fbPrivate = llmBudgetSnapshotToNotification(
    sid,
    makeSnapshot(seed, {
      selected: { reason: 'fallback', account: `acct-a-${seed}` },
      fallback: { provider: `private-pool-${seed}` },
    }),
    pace1.alert.key,
    policy,
  );
  if (
    !fbPrivate.alert.send
    || fbPrivate.alert.key !== 'fallback:unknown'
    || fbPrivate.alert.text.includes(`private-pool-${seed}`)
    || fbPrivate.notification?.kind !== 'escalation'
  ) {
    return fail('fallback-redaction-failed', fbPrivate);
  }
  store.push(fbPrivate.notification);

  // 3c. Imminent expiry -> kind='escalation'
  const nowMs = BASE_TS + seed * DAY_MS;
  const expSoon = llmBudgetSnapshotToNotification(
    sid,
    makeSnapshot(seed, {
      credits: {
        total: 120_000,
        usedToday: 0,
        paceTarget: 2_000,
        expiresAt: new Date(nowMs + 3 * DAY_MS).toISOString(),
        useFirst: true,
      },
    }),
    fbPrivate.alert.key,
    policy,
  );
  if (!expSoon.alert.send || expSoon.alert.key !== 'expiry:3' || expSoon.notification?.kind !== 'escalation') {
    return fail('expiry-alert-failed', expSoon);
  }
  store.push(expSoon.notification);

  // 3d. Blocked -> kind='error'
  const blocked = llmBudgetSnapshotToNotification(
    sid,
    makeSnapshot(seed, { selected: { reason: 'none' } }),
    expSoon.alert.key,
    policy,
  );
  if (!blocked.alert.send || blocked.alert.key !== 'blocked' || blocked.notification?.kind !== 'error') {
    return fail('blocked-alert-failed', blocked);
  }
  store.push(blocked.notification);

  // 3e. On-pace silence
  const okSnap = buildLlmBudgetAlert(
    makeSnapshot(seed, {
      credits: {
        total: 120_000,
        usedToday: 2_500,
        paceTarget: 2_000,
        expiresAt: new Date(nowMs + 45 * DAY_MS).toISOString(),
        useFirst: true,
      },
      selected: { reason: 'credits', account: `acct-b-${seed}` },
    }),
    undefined,
    policy,
  );
  if (okSnap.send || okSnap.key !== 'ok') {
    return fail('on-pace-not-silent', okSnap);
  }

  const events = store.list(sid);
  if (events.length !== 4 || store.unreadCount(sid) !== 4) {
    return fail('notification-store-count-mismatch', { count: events.length, unread: store.unreadCount(sid) });
  }

  ctx.recorder.event('sup:notify-into-notifications', {
    seed,
    engine: ctx.engine,
    srcNotifyFiles: 0,
    storedAlerts: events.length,
    kinds: events.map((e) => e.kind),
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'NOTIFY-INTO-NOTIFICATIONS',
    title: 'NOTIFY-INTO-NOTIFICATIONS: src/notify deleted (0 files), LLM budget alerts adapted into src/notifications NotificationStore across 5 seeds',
    run: sceneNotifyIntoNotifications,
  },
];
