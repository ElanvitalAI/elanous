import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { grokUsageToCreditAxis, grokUsageToSubscriptionAxis, parseGrokBilling } from '../../../grok/usage.js';
import { phaseStatePath, resetPhaseMemo } from '../../../kit/resource-facts/llm-roles.js';
import { loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { liveGrokQuotaIo, liveReviewDecision } from '../../../kit/review-mix/live.js';
import { LLM_USAGE_REFRESH_MS, llmUsageCachePath, llmUsageSnapshotFromReport, writeLlmUsageSnapshot } from '../../../statusline/sources/llm-usage.js';
import type { SimWorldScenario } from '../types.js';

export const grokReset: SimWorldScenario = {
  id: 'GOAL-GROK-RESET-UNKNOWN-USAGE-PROOF',
  title: 'Review falls back to Grok after a weekly reset while usage is unknown',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const previousConfig = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    const previousState = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = stateRoot;
    setElanousConfigDir(stateRoot);
    try {
      const phasePath = phaseStatePath(stateRoot);
      mkdirSync(dirname(phasePath), { recursive: true });
      writeFileSync(phasePath, JSON.stringify({ phase: 'subscription', since: new Date().toISOString(), why: ctx.scenarioId }));
      resetPhaseMemo();

      const start = '2026-12-13T00:00:00Z';
      const now = Date.parse(start);
      const usage = parseGrokBilling({
        currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', start, end: '2026-12-20T00:00:00Z' },
      })!;
      const snapshot = llmUsageSnapshotFromReport({
        accountCounts: { grok: 1, codex: 0, openrouter: 0 },
        rows: [{
          provider: 'grok', accountName: 'default', accountCount: 1, soleAccount: true,
          credits: grokUsageToCreditAxis(usage), subscription: grokUsageToSubscriptionAxis(usage),
          resetCredits: { status: 'not-applicable' },
        }],
      }, now);
      writeLlmUsageSnapshot(llmUsageCachePath(stateRoot), snapshot);

      // Grok is no reviewer of the shipped policy since 12-18; the reading of its unknown usage is proved with a policy that names it.
      const policy = { ...loadReviewMixPolicy(), whenBlocked: ['grok'] as const };
      const decide = (at: number) => liveReviewDecision(ctx.seed, {
        policy,
        stateRoot, now: at, codexLevel: () => 'L3', geminiBlocked: () => 'synthetic Gemini quota limit',
        loggedIn: () => false, probe: () => null,
        grokQuota: { ...liveGrokQuotaIo(stateRoot), cached: () => 'unknown' },
      });
      const afterReset = decide(now);
      const afterRefresh = decide(now + LLM_USAGE_REFRESH_MS);
      const usedPercent = snapshot.accounts[0]?.usedPercent;
      ctx.recorder.event('grok-reset:review-decision', {
        afterReset: afterReset.line, afterRefresh: afterRefresh.line, usedPercent,
      });
      if (afterReset.reviewer !== 'grok' || !afterRefresh.blocked.grok?.includes('unmeasured') || afterRefresh.reviewer !== null || usedPercent !== null) {
        return { ok: false, diff: `fresh: ${afterReset.line}; expired: ${afterRefresh.line}; measured: ${usedPercent}` };
      }
      return { ok: true };
    } finally {
      if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previousState;
      if (previousConfig === undefined) resetElanousConfigDir();
      else setElanousConfigDir(previousConfig, previousSource);
      resetPhaseMemo();
    }
  },
};

export const simWorldScenarios = [grokReset];
