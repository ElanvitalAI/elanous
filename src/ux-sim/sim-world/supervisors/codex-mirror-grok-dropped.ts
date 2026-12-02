import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  collectProviderAccessMirrorsWithReport,
  formatProviderMirrorSummary,
  loadProviderAccessMirrorPolicy,
} from '../../../oauth/provider-access-mirror.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUP-CODEX-MIRROR-GROK-DROPPED',
    title: 'CODEX-MIRROR-GROK-DROPPED: keeps live Grok token in providers=grok and refreshes expiring tokens without leaking refresh_token',
    async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
      const scratch = mkdtempSync(join(tmpdir(), `sim-codex-mirror-grok-s${ctx.seed}-`));
      try {
        const policy = loadProviderAccessMirrorPolicy();
        mkdirSync(join(scratch, '.grok'), { recursive: true });
        const authPath = join(scratch, '.grok', 'auth.json');
        const now = Date.now();
        const midRemaining = Math.floor((policy.grokMinMirrorLifetimeMs + policy.grokRefreshBelowMs) / 2);
        const secretRefresh = `refresh-secret-seed-${ctx.seed}`;

        // 1. Mid-window Grok token (e.g. ~69m remaining) stays mirrored even when refresh returns unchanged.
        writeFileSync(authPath, JSON.stringify({
          [`https://auth.x.ai::seed-${ctx.seed}`]: {
            key: `grok-live-s${ctx.seed}`,
            expires_at: new Date(now + midRemaining).toISOString(),
            refresh_token: secretRefresh,
            user_id: `u-${ctx.seed}`,
          },
        }));
        const liveReport = collectProviderAccessMirrorsWithReport({
          home: scratch,
          now,
          autoRefreshGrok: true,
          refreshGrok: () => 'unchanged',
        });

        // 2. Near-expiry Grok token triggers one-shot refresh and ships the refreshed access token.
        writeFileSync(authPath, JSON.stringify({
          [`https://auth.x.ai::seed-${ctx.seed}`]: {
            key: `grok-old-s${ctx.seed}`,
            expires_at: new Date(now + Math.floor(policy.grokMinMirrorLifetimeMs / 2)).toISOString(),
            refresh_token: secretRefresh,
            user_id: `u-${ctx.seed}`,
          },
        }));
        let refreshedOnce = 0;
        const refreshedReport = collectProviderAccessMirrorsWithReport({
          home: scratch,
          now,
          autoRefreshGrok: true,
          refreshGrok: () => {
            refreshedOnce += 1;
            writeFileSync(authPath, JSON.stringify({
              [`https://auth.x.ai::seed-${ctx.seed}`]: {
                key: `grok-fresh-s${ctx.seed}`,
                expires_at: new Date(now + policy.grokRefreshBelowMs * 3).toISOString(),
                refresh_token: secretRefresh,
                user_id: `u-${ctx.seed}`,
              },
            }));
            return 'refreshed';
          },
        });

        const checks = {
          policyOk: policy.policyId === 'codex-mirror-grok-policy',
          liveIncluded: liveReport.mirrors.map((m) => m.provider).includes('grok'),
          liveSummaryOk: formatProviderMirrorSummary(liveReport) === 'providers=grok',
          refreshedOnce: refreshedOnce === 1,
          refreshedIncluded: refreshedReport.mirrors.some((m) => m.provider === 'grok' && m.access === `grok-fresh-s${ctx.seed}`),
          noRefreshLeak: !JSON.stringify(liveReport).includes(secretRefresh) && !JSON.stringify(refreshedReport).includes(secretRefresh),
        };

        ctx.recorder.event('codex-mirror-grok.verified', { seed: ctx.seed, engine: ctx.engine, checks });
        if (!Object.values(checks).every(Boolean)) {
          return { ok: false, reason: 'codex-mirror-grok-sim-failed', diff: JSON.stringify(checks) };
        }
        return { ok: true };
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    },
  },
];
