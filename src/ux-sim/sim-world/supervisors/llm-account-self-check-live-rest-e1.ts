// LLM-ACCOUNT-SELF-CHECK-LIVE-REST-E1 — Stale usage sample triggers one fresh measurement in live account self-check
// Done-when: 사용률 표본 낡음 = 재측정 한 번
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  decideAccountSelfCheck,
  runLiveAccountSelfCheck,
} from '../../../kit/resource-facts/llm-account-self-check.js';
import {
  llmUsageCachePath,
  readLlmUsageSnapshot,
  writeLlmUsageSnapshot,
} from '../../../statusline/sources/llm-usage.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LLM-ACCOUNT-SELF-CHECK-LIVE-REST-E1',
    title: 'Stale usage sample triggers one fresh measurement in live account self-check',
    async run(ctx) {
      const nowMs = Date.parse('2026-12-25T00:00:00.000Z');
      const staleTs = nowMs - 15 * 60_000;
      const cachePath = llmUsageCachePath(ctx.universeRoot);

      // 1) Stale usage sample (codex:default=20%, stale) -> triggers ONE fresh measurement (codex:default=100%, third=40%).
      writeLlmUsageSnapshot(cachePath, {
        ts: staleTs,
        accounts: [
          { provider: 'codex', account: 'default', usedPercent: 20, status: 'ok' },
          { provider: 'codex', account: 'third', usedPercent: 40, status: 'ok' },
        ],
      });

      let refreshCalls = 0;
      const refreshUsage = () => {
        refreshCalls += 1;
        writeLlmUsageSnapshot(cachePath, {
          ts: nowMs,
          accounts: [
            { provider: 'codex', account: 'default', usedPercent: 100, status: 'ok' },
            { provider: 'codex', account: 'third', usedPercent: 40, status: 'ok' },
          ],
        });
        return readLlmUsageSnapshot(cachePath);
      };

      const res = runLiveAccountSelfCheck(
        { host: 'minim5', provider: 'codex', account: 'default', leased: false },
        { stateRoot: ctx.universeRoot, now: () => nowMs, refreshUsage },
      );
      ctx.recorder.event('llm-account-self-check.live', {
        refreshed: res.refreshed,
        refreshCount: res.refreshCount,
        refreshCalls,
        stale: res.stale,
        usedPercent: res.reading.usedPercent,
        action: res.decision?.action ?? null,
      });

      if (!res.refreshed || res.refreshCount !== 1 || refreshCalls !== 1) {
        return simWorldFailure(
          `expected exactly 1 fresh measurement on stale sample, got refreshed=${res.refreshed} refreshCount=${res.refreshCount} refreshCalls=${refreshCalls}`,
        );
      }
      if (res.stale || res.reading.usedPercent !== 100) {
        return simWorldFailure(
          `expected refreshed reading usedPercent=100 and stale=false, got stale=${res.stale} usedPercent=${res.reading.usedPercent}`,
        );
      }
      const expectedAction = { kind: 'lease', provider: 'codex', to: 'third', usedPercent: 40 };
      if (!res.decision || !isDeepStrictEqual(res.decision.action, expectedAction)) {
        return simWorldFailure(
          `expected lease decision ${JSON.stringify(expectedAction)}, got ${JSON.stringify(res.decision)}`,
        );
      }

      // 2) Second check immediately after uses the fresh snapshot and does not remeasure.
      const res2 = runLiveAccountSelfCheck(
        { host: 'minim5', provider: 'codex', account: 'default', leased: false },
        { stateRoot: ctx.universeRoot, now: () => nowMs, refreshUsage },
      );
      if (res2.refreshed || res2.refreshCount !== 0 || refreshCalls !== 1) {
        return simWorldFailure(
          `expected 0 remeasurements on fresh sample, got refreshed=${res2.refreshed} refreshCount=${res2.refreshCount} refreshCalls=${refreshCalls}`,
        );
      }

      // 3) Stale sample where refresh fails -> still only 1 measurement attempt, fails closed (decision=null, usedPercent=null).
      const failRoot = join(ctx.universeRoot, 'fail-case');
      writeLlmUsageSnapshot(llmUsageCachePath(failRoot), {
        ts: staleTs,
        accounts: [
          { provider: 'codex', account: 'default', usedPercent: 100, status: 'ok' },
          { provider: 'codex', account: 'third', usedPercent: 40, status: 'ok' },
        ],
      });
      let failRefreshCalls = 0;
      const resFail = runLiveAccountSelfCheck(
        { host: 'minim5', provider: 'codex', account: 'default', leased: false },
        {
          stateRoot: failRoot,
          now: () => nowMs,
          refreshUsage: () => {
            failRefreshCalls += 1;
            return null;
          },
        },
      );
      if (!resFail.refreshed || resFail.refreshCount !== 1 || failRefreshCalls !== 1 || !resFail.stale || resFail.reading.usedPercent !== null || resFail.decision !== null) {
        return simWorldFailure(
          `expected fail-closed result with 1 refresh attempt, got ${JSON.stringify(resFail)} failRefreshCalls=${failRefreshCalls}`,
        );
      }

      // 4) E1: existing pure decideAccountSelfCheck remains pinned.
      const pinned = decideAccountSelfCheck(
        { host: 'minim5', provider: 'codex', account: 'default', usedPercent: 100, leased: false },
        [
          { account: 'default', status: { kind: 'subscription', weeklyUsedPercent: 100 } },
          { account: 'third', status: { kind: 'subscription', weeklyUsedPercent: 40 } },
        ],
      );
      if (!pinned || !isDeepStrictEqual(pinned.action, expectedAction)) {
        return simWorldFailure(`expected pinned decideAccountSelfCheck action, got ${JSON.stringify(pinned)}`);
      }

      ctx.recorder.event('simkit.metric', {
        tasks: 4,
        completed: 4,
        hints: 0,
        calls: refreshCalls + failRefreshCalls,
        costUsd: 0,
        timeMs: 1,
      });
      return { ok: true };
    },
  },
];
