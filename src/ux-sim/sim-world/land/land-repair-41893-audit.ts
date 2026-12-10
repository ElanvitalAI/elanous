import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { resetLlmAccountPackCache } from '../../../kit/resource-facts/llm-accounts.js';
import { llmAccountDecision, resetAppliedBeats, resetLlmDecisionCache } from '../../../kit/resource-facts/llm-decide.js';
import { llmAccountsViewYaml } from '../../../kit/resource-facts/llm-pack.js';
import { accountPolicyVeto } from '../../../llm-route/route-store.js';
import { pickRoute, type RoutePolicy } from '../../../llm-route/router.js';
import { creditCandidatesByBalance, decideCodexRotation, type RotationCandidate } from '../../../oauth/codex-account-rotation.js';
import type { SimWorldScenario } from '../types.js';

export const CELL = 'LAND-REPAIR-41893-1';
const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const AUDIT_PATH = 'graphs/loop-agents/land-steward/repair-41893-audit.md';
const EXPECTED_MAIN_SHA = '84a2044e6d69e9b54b6aebb57f1eb238c4fd4760';
const EXPECTED_PR_HEAD_SHA = 'dfeaa3824e4f1523f0d3cbc98e0c154815e92fb3';
const EXPECTED_MERGE_BASE_SHA = 'da934d295c25f08cbcf244bce51175a0b671e5c3';
const ENV_KEYS = ['LLM_ACCOUNT_POLICY_PACK', 'LLM_ACCOUNT_POLICY_OVERLAY', 'RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR'] as const;

function readPinnedSha(text: string, label: string): string | undefined {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`- ${escaped}: \`([0-9a-f]{40})\``).exec(text);
  return match?.[1];
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-41893-AUDIT',
  title: 'Verify origin/main equivalence gaps for PR #41893 non-destructively',
  async run(ctx) {
    const audit = readFileSync(join(REPO_ROOT, AUDIT_PATH), 'utf8');
    const mainSha = readPinnedSha(audit, 'Fetched `origin/main`');
    const prHeadSha = readPinnedSha(audit, 'Fetched PR #41893 head');
    const mergeBaseSha = readPinnedSha(audit, 'Merge base');
    const llmDecideSrc = readFileSync(join(REPO_ROOT, 'src/kit/resource-facts/llm-decide.ts'), 'utf8');
    const hasUseAccessor = llmDecideSrc.includes('decidedAccountsForUse');
    const hasCreditAccessor = llmDecideSrc.includes('decidedCreditRoute');

    ctx.recorder.event('audit.main-check', {
      cell: CELL,
      mainSha: mainSha ?? null,
      prHeadSha: prHeadSha ?? null,
      mergeBaseSha: mergeBaseSha ?? null,
      hasUseAccessor,
      hasCreditAccessor,
      superseded: false,
    });

    if (mainSha !== EXPECTED_MAIN_SHA || prHeadSha !== EXPECTED_PR_HEAD_SHA || mergeBaseSha !== EXPECTED_MERGE_BASE_SHA) {
      return { ok: false, reason: 'Audit doc SHAs do not match pinned snapshot', diff: JSON.stringify({ mainSha, prHeadSha, mergeBaseSha }) };
    }
    if (hasUseAccessor || hasCreditAccessor) {
      return { ok: false, reason: 'origin/main gained accessors unexpectedly; re-evaluate supersession verdict', diff: JSON.stringify({ hasUseAccessor, hasCreditAccessor }) };
    }

    const saved = ENV_KEYS.map(k => process.env[k]);
    const dir = mkdtempSync(join(tmpdir(), 'audit-41893-'));
    try {
      const overlay = [
        'providers:',
        '  openai-codex:',
        '    order: [alpha, beta, default]',
        '    credit_order: listed',
        '    accounts:',
        '      default:',
        '        credits: true',
        '        uses: { review: false, judge: false, implementation: true }',
        '      alpha:',
        '        credits: true',
        '        uses: { review: true, judge: true }',
        '      beta:',
        '        credits: true',
      ].join('\n');
      writeFileSync(join(dir, 'pack.yaml'), llmAccountsViewYaml());
      writeFileSync(join(dir, 'overlay.yaml'), `${overlay}\n`);
      process.env.LLM_ACCOUNT_POLICY_PACK = join(dir, 'pack.yaml');
      process.env.LLM_ACCOUNT_POLICY_OVERLAY = join(dir, 'overlay.yaml');
      process.env.RESOURCE_FACTS_LEDGER = join(dir, 'events.jsonl');
      process.env.ELANOUS_STATE_DIR = join(dir, 'state');
      resetLlmAccountPackCache();
      resetLlmDecisionCache();
      resetAppliedBeats();

      const policy: RoutePolicy = {
        version: 1,
        capPct: 90,
        alarmTo: 'OP',
        routes: {
          'codex-default': { provider: 'codex', accounts: ['default'], engine: 'terra', model: 'sim-model', cost: 'subscription' },
          'codex-alpha': { provider: 'codex', accounts: ['alpha'], engine: 'terra', model: 'sim-model', cost: 'subscription' },
        },
        uses: {
          review: { order: ['codex-default', 'codex-alpha'], whenAllDown: 'wait' },
          judge: { order: ['codex-default', 'codex-alpha'], whenAllDown: 'wait' },
          implementation: { order: ['codex-default', 'codex-alpha'], whenAllDown: 'cheapest' },
        },
      };
      const usage = [
        { provider: 'codex', account: 'default', usedPercent: 10, status: 'ok' as const },
        { provider: 'codex', account: 'alpha', usedPercent: 20, status: 'ok' as const },
      ];
      const pick = (use: string) => pickRoute({
        policy, use, usage, health: {}, nowMs: Date.parse('2026-12-02T02:00:00.000Z'), veto: accountPolicyVeto,
      }).route;
      const picked = { review: pick('review'), judge: pick('judge'), implementation: pick('implementation') };

      const creditRoute = llmAccountDecision('land-repair-audit').creditRoute['openai-codex'];
      const candidates: RotationCandidate[] = [
        { name: 'alpha', storeKey: 'openai-codex:alpha', home: '/h/alpha', reached: true, creditBalance: 5000, hasCredits: true },
        { name: 'beta', storeKey: 'openai-codex:beta', home: '/h/beta', reached: true, creditBalance: 25000, hasCredits: true },
        { name: 'default', storeKey: 'openai-codex', home: '/h/default', reached: true, creditBalance: 50000, hasCredits: true },
      ];
      const rotation = decideCodexRotation({
        enabled: true,
        explicit: false,
        current: { name: 'default', storeKey: 'openai-codex', home: '/h/default', source: 'default' },
        currentReached: true,
        currentUsedPercent: 100,
        currentCreditBalance: 50000,
        currentHasCredits: true,
        resetCreditAvailability: 'unavailable',
        creditsAllowed: true,
        creditReserve: 1000,
        creditAccounts: creditRoute?.accounts ?? ['alpha', 'beta', 'default'],
        candidates,
      });
      const byBalance = creditCandidatesByBalance(candidates, 1000, creditRoute?.accounts ?? ['alpha', 'beta', 'default']).map(c => c.name);

      ctx.recorder.event('audit.behavior-gap', {
        cell: CELL,
        picked,
        rotationReason: rotation.reason,
        rotationTo: rotation.to?.name ?? null,
        byBalance,
      });

      const ok = picked.review === 'codex-default'
        && picked.judge === 'codex-default'
        && picked.implementation === 'codex-default'
        && rotation.reason === 'credits-allowed'
        && rotation.to === undefined
        && JSON.stringify(byBalance) === JSON.stringify(['default', 'beta', 'alpha']);
      return ok
        ? { ok: true }
        : { ok: false, reason: 'Expected origin/main gap was superseded', diff: JSON.stringify({ picked, rotation, byBalance }) };
    } finally {
      ENV_KEYS.forEach((key, index) => {
        if (saved[index] === undefined) delete process.env[key];
        else process.env[key] = saved[index];
      });
      resetLlmAccountPackCache();
      resetLlmDecisionCache();
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
